import { Injectable, BadRequestException, InternalServerErrorException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { WithdrawDto } from './dto/withdraw.dto';
import { KycStatus, TransactionStatus, TransactionType } from '@prisma/client';
import axios from 'axios';
import * as crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';

@Injectable()
export class LedgerService {
    private readonly KUDICOIN_TO_USD_RATE = 0.001;
    private readonly FLW_BASE_URL = 'https://api.flutterwave.com/v3';
    private readonly DEFAULT_DEVELOPER_SHARE = 0.70;

    constructor(
        private prisma: PrismaService,
        private configService: ConfigService,
    ) { }

    private async getLiveExchangeRate(): Promise<number> {
        try {
            const response = await axios.get('https://api.exchangerate-api.com/v4/latest/USD');
            if (response.data && response.data.rates && response.data.rates.NGN) {
                return response.data.rates.NGN;
            }
        } catch (e) {
            const error = e as any;
            console.error('Failed to fetch live exchange rate, falling back to ENV default.', error.message);
        }

        return Number(this.configService.get<number>('DEFAULT_USD_NGN_RATE')) || 1500;
    }

    private calculateRevenueSplit(grossAmountUsd: number, developerShareRatio: number = this.DEFAULT_DEVELOPER_SHARE) {
        const cleanGross = Number(grossAmountUsd.toFixed(2));
        const ratio = Math.min(0.95, Math.max(0.10, Number(developerShareRatio) || this.DEFAULT_DEVELOPER_SHARE));
        const platformFeeRatio = Number((1 - ratio).toFixed(4));
        const platformFeeUsd = Number((cleanGross * platformFeeRatio).toFixed(2));
        const developerShareUsd = Number((cleanGross - platformFeeUsd).toFixed(2));

        return {
            grossAmountUsd: cleanGross,
            platformFeeUsd,
            developerShareUsd,
            developerPercent: Math.round(ratio * 100),
            platformPercent: Math.round(platformFeeRatio * 100),
        };
    }

    async getAppSdkConfig(apiKey: string, appId: string) {
        if (!apiKey) throw new UnauthorizedException('Missing x-api-key header');

        const developer = await this.prisma.user.findUnique({ where: { apiKey } });
        if (!developer) throw new UnauthorizedException('Invalid Mavuly API key');

        const app = await this.prisma.developerApp.findFirst({
            where: { id: appId, developerId: developer.id },
        });
        if (!app) throw new NotFoundException('App not found for this API key');

        const isApproved = app.moderationStatus === 'APPROVED';

        return {
            appId: app.id,
            appName: app.name,
            moderationStatus: app.moderationStatus,
            monetizationEnabled: isApproved,
            revenueSplit: {
                developerPercent: Math.round(Number(app.revenueSharePercent) * 100),
                mavulyPercent: Math.round((1 - Number(app.revenueSharePercent)) * 100),
            },
            ads: isApproved
                ? {
                    provider: app.adProvider,
                    adsterraDirectLink: app.adsterraDirectLink,
                    adsterraScriptUrl: app.adsterraScriptUrl,
                    bannerAdUnitId: app.bannerAdUnitId,
                    interstitialAdUnitId: app.interstitialAdUnitId,
                    rewardedAdUnitId: app.rewardedAdUnitId,
                }
                : null,
            checkout: {
                endpoint: 'https://api.mavuly.com/api/v1/ledger/app-checkout',
                currencies: ['NGN', 'USD'],
            },
        };
    }

    private async deliverDeveloperPostback(
        developer: { postbackUrl?: string | null; apiSecret?: string | null },
        event: {
            id: string;
            appId: string;
            reference: string;
            grossAmountUsd: any;
            platformFeeUsd: any;
            developerShareUsd: any;
            playerEmail?: string | null;
            itemId?: string | null;
        },
    ) {
        if (!developer.postbackUrl) return false;

        const payload = {
            event: 'app_payment.completed',
            reference: event.reference,
            appId: event.appId,
            playerEmail: event.playerEmail,
            itemId: event.itemId,
            grossAmountUsd: Number(event.grossAmountUsd),
            platformFeeUsd: Number(event.platformFeeUsd),
            developerShareUsd: Number(event.developerShareUsd),
            timestamp: new Date().toISOString(),
        };

        const signature = crypto
            .createHmac('sha256', developer.apiSecret || 'mavuly_postback')
            .update(JSON.stringify(payload))
            .digest('hex');

        try {
            await axios.post(developer.postbackUrl, payload, {
                headers: {
                    'Content-Type': 'application/json',
                    'x-mavuly-signature': signature,
                },
                timeout: 8000,
            });
            await this.prisma.appRevenueEvent.update({
                where: { id: event.id },
                data: { postbackDelivered: true },
            });
            return true;
        } catch (err: any) {
            console.error(`Developer postback failed for ${event.reference}:`, err.message);
            return false;
        }
    }

    async convertCoinsToDollars(userId: string, coinsToConvert: number) {
        if (coinsToConvert < 1000) {
            throw new BadRequestException('Minimum conversion amount is 1,000 KudiCoins.');
        }

        return this.prisma.$transaction(async (tx) => {
            const user = await tx.user.findUnique({ where: { id: userId } });
            if (!user || user.coinBalance < coinsToConvert) {
                throw new BadRequestException('Insufficient KudiCoins to convert.');
            }

            const usdReward = coinsToConvert * this.KUDICOIN_TO_USD_RATE;

            await tx.user.update({
                where: { id: userId },
                data: {
                    coinBalance: { decrement: coinsToConvert },
                    escrowBalance: { increment: usdReward }
                }
            });

            await tx.transaction.create({
                data: {
                    userId,
                    amount: usdReward,
                    type: TransactionType.REWARD,
                    status: TransactionStatus.COMPLETED,
                    reference: `CONVERT-${Date.now()}-${userId.substring(0, 5)}`,
                    description: `Converted ${coinsToConvert} KudiCoins to $${usdReward.toFixed(2)}`
                }
            });

            return {
                message: 'Coins successfully converted to Dollars!',
                coinsDeducted: coinsToConvert,
                usdAdded: usdReward
            };
        });
    }

    async requestWithdrawal(userId: string, dto: WithdrawDto) {
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            include: { bankAccount: true },
        });

        if (!user) throw new BadRequestException('User not found');
        if (user.kycStatus !== KycStatus.VERIFIED || !user.bankAccount) {
            throw new BadRequestException('You must verify your bank account before withdrawing.');
        }

        if (Number(user.escrowBalance) < dto.amount) {
            throw new BadRequestException(`Insufficient funds. You only have $${Number(user.escrowBalance).toFixed(2)}.`);
        }

        const liveRate = await this.getLiveExchangeRate();
        const ngnAmount = Math.floor(dto.amount * liveRate);
        const reference = `WD-${Date.now()}-${uuidv4().substring(0, 8)}`;

        const pendingTx = await this.prisma.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: userId },
                data: { escrowBalance: { decrement: dto.amount } },
            });

            return tx.transaction.create({
                data: {
                    userId,
                    amount: dto.amount,
                    type: TransactionType.WITHDRAWAL,
                    status: TransactionStatus.PENDING,
                    reference,
                    description: `Withdrawal of $${dto.amount} (₦${ngnAmount}) to ${user.bankAccount!.bankName}`,
                },
            });
        });

        try {
            const secretKey = this.configService.get<string>('FLUTTERWAVE_SECRET_KEY');

            const flwResponse = await axios.post(
                `${this.FLW_BASE_URL}/transfers`,
                {
                    account_bank: user.bankAccount.bankCode,
                    account_number: user.bankAccount.accountNumber,
                    amount: ngnAmount,
                    narration: 'Mavuly Payout',
                    currency: 'NGN',
                    reference: reference,
                },
                { headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' } }
            );

            if (flwResponse.data.status !== 'success') {
                throw new Error('Flutterwave returned non-success status');
            }

            await this.prisma.transaction.update({
                where: { id: pendingTx.id },
                data: { status: TransactionStatus.COMPLETED },
            });

            return {
                message: 'Withdrawal successful! Funds are on the way.',
                usdDeducted: dto.amount,
                fiatAmount: `₦${ngnAmount}`,
                exchangeRateUsed: liveRate,
                status: 'COMPLETED',
            };

        } catch (error: any) {
            await this.prisma.$transaction([
                this.prisma.user.update({
                    where: { id: userId },
                    data: { escrowBalance: { increment: dto.amount } },
                }),
                this.prisma.transaction.update({
                    where: { id: pendingTx.id },
                    data: { status: TransactionStatus.FAILED, description: 'Withdrawal failed. Funds refunded.' },
                }),
            ]);

            throw new InternalServerErrorException(
                `Withdrawal failed. Your funds have been refunded. Reason: ${error.response?.data?.message || error.message}`
            );
        }
    }

    async initializeAppPaymentCheckout(
        apiKey: string,
        dto: {
            appId: string;
            amount: number;
            currency?: 'USD' | 'NGN';
            playerEmail: string;
            playerName?: string;
            itemId?: string;
            description?: string;
            redirectUrl?: string;
        },
    ) {
        if (!apiKey) throw new UnauthorizedException('Missing x-api-key header');
        if (!dto.amount || dto.amount <= 0) throw new BadRequestException('Amount must be greater than 0');
        if (!dto.playerEmail) throw new BadRequestException('playerEmail is required');

        const developer = await this.prisma.user.findUnique({ where: { apiKey } });
        if (!developer) throw new UnauthorizedException('Invalid Mavuly API key');

        const app = await this.prisma.developerApp.findFirst({
            where: { id: dto.appId, developerId: developer.id },
        });
        if (!app) throw new NotFoundException('Developer app not found for this API key');
        if (app.moderationStatus !== 'APPROVED') {
            throw new BadRequestException('This app is still pending admin approval before accepting live payments.');
        }

        const currency = dto.currency === 'NGN' ? 'NGN' : 'USD';
        const liveRate = currency === 'NGN' ? await this.getLiveExchangeRate() : 1;
        const estimatedGrossUsd = currency === 'NGN' ? dto.amount / liveRate : dto.amount;
        const split = this.calculateRevenueSplit(estimatedGrossUsd, Number(app.revenueSharePercent));

        const txRef = `APP-PAY-${Date.now()}-${uuidv4().substring(0, 8)}`;
        const secretKey = this.configService.get<string>('FLUTTERWAVE_SECRET_KEY');

        await this.prisma.appRevenueEvent.create({
            data: {
                appId: app.id,
                developerId: developer.id,
                source: 'IN_APP_PURCHASE',
                reference: txRef,
                currency,
                originalAmount: dto.amount,
                grossAmountUsd: split.grossAmountUsd,
                platformFeeUsd: split.platformFeeUsd,
                developerShareUsd: split.developerShareUsd,
                status: TransactionStatus.PENDING,
                playerEmail: dto.playerEmail,
                itemId: dto.itemId || null,
                description: dto.description || `In-app purchase on ${app.name}`,
            },
        });

        try {
            const response = await axios.post(
                `${this.FLW_BASE_URL}/payments`,
                {
                    tx_ref: txRef,
                    amount: dto.amount,
                    currency,
                    redirect_url: dto.redirectUrl || 'https://mavuly.com',
                    customer: {
                        email: dto.playerEmail,
                        name: dto.playerName || dto.playerEmail.split('@')[0],
                    },
                    meta: {
                        appId: app.id,
                        developerId: developer.id,
                        itemId: dto.itemId || '',
                    },
                    customizations: {
                        title: `${app.name} via Mavuly`,
                        description: dto.description || `In-app purchase on ${app.name}`,
                    },
                },
                { headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' } },
            );

            return {
                checkoutUrl: response.data?.data?.link,
                txRef,
                currency,
                grossAmount: dto.amount,
                estimatedGrossUsd: split.grossAmountUsd,
                mavulyFeePercent: split.platformPercent,
                developerSharePercent: split.developerPercent,
            };
        } catch (e) {
            const error = e as any;
            throw new InternalServerErrorException(
                `Could not initialize app payment link: ${error.response?.data?.message || error.message}`,
            );
        }
    }

    async settleAppRevenueEvent(
        appId: string,
        grossAmountUsd: number,
        source: 'AD_REVENUE' | 'PLAY_STORE' | 'APP_STORE' | 'IN_APP_PURCHASE',
        description?: string,
        reference?: string,
    ) {
        if (!grossAmountUsd || grossAmountUsd <= 0) {
            throw new BadRequestException('grossAmountUsd must be greater than 0');
        }

        const app = await this.prisma.developerApp.findUnique({
            where: { id: appId },
            include: { developer: true },
        });
        if (!app) throw new NotFoundException('Developer app not found');

        const txRef = reference || `APP-REV-${source}-${Date.now()}-${uuidv4().substring(0, 6)}`;
        const existing = await this.prisma.appRevenueEvent.findUnique({ where: { reference: txRef } });
        if (existing && existing.status === TransactionStatus.COMPLETED) {
            throw new BadRequestException('This revenue reference has already been settled.');
        }

        const split = this.calculateRevenueSplit(grossAmountUsd, Number(app.revenueSharePercent));
        const desc = description || `${source.replace('_', ' ')} payout for ${app.name} (${split.developerPercent}/${split.platformPercent} split)`;

        const event = await this.prisma.$transaction(async (tx) => {
            const savedEvent = await tx.appRevenueEvent.upsert({
                where: { reference: txRef },
                update: {
                    grossAmountUsd: split.grossAmountUsd,
                    platformFeeUsd: split.platformFeeUsd,
                    developerShareUsd: split.developerShareUsd,
                    status: TransactionStatus.COMPLETED,
                    description: desc,
                },
                create: {
                    appId: app.id,
                    developerId: app.developerId,
                    source,
                    reference: txRef,
                    currency: 'USD',
                    originalAmount: split.grossAmountUsd,
                    grossAmountUsd: split.grossAmountUsd,
                    platformFeeUsd: split.platformFeeUsd,
                    developerShareUsd: split.developerShareUsd,
                    status: TransactionStatus.COMPLETED,
                    description: desc,
                },
            });

            await tx.developerApp.update({
                where: { id: app.id },
                data: {
                    grossRevenueUsd: { increment: split.grossAmountUsd },
                    platformFeeUsd: { increment: split.platformFeeUsd },
                    developerNetUsd: { increment: split.developerShareUsd },
                },
            });

            await tx.user.update({
                where: { id: app.developerId },
                data: {
                    escrowBalance: { increment: split.developerShareUsd },
                },
            });

            await tx.transaction.create({
                data: {
                    userId: app.developerId,
                    amount: split.developerShareUsd,
                    type: TransactionType.REWARD,
                    status: TransactionStatus.COMPLETED,
                    reference: `DEV-SHARE-${txRef}`,
                    description: `${split.developerPercent}% Developer Revenue Share for ${app.name} (Gross $${split.grossAmountUsd.toFixed(2)})`,
                },
            });

            await tx.transaction.create({
                data: {
                    userId: app.developerId,
                    amount: split.platformFeeUsd,
                    type: TransactionType.PLATFORM_PROFIT,
                    status: TransactionStatus.COMPLETED,
                    reference: `MAV-FEE-${txRef}`,
                    description: `${split.platformPercent}% Mavuly Publisher Fee for ${app.name}`,
                },
            });

            await tx.escrowTransaction.create({
                data: {
                    developerId: app.developerId,
                    amount: split.developerShareUsd,
                    type: 'RELEASE',
                    status: 'COMPLETED',
                    reference: `REV-REL-${txRef}`,
                    metadata: {
                        appId: app.id,
                        appName: app.name,
                        source,
                        grossAmountUsd: split.grossAmountUsd,
                        platformFeeUsd: split.platformFeeUsd,
                        developerShareUsd: split.developerShareUsd,
                    },
                },
            });

            await tx.notification.create({
                data: {
                    userId: app.developerId,
                    message: `💸 You earned $${split.developerShareUsd.toFixed(2)} (${split.developerPercent}% share) from ${app.name}! Gross: $${split.grossAmountUsd.toFixed(2)} | Mavuly Publishing Fee (${split.platformPercent}%): $${split.platformFeeUsd.toFixed(2)}.`,
                },
            });

            return savedEvent;
        });

        return {
            message: 'App revenue settled with 70/30 publisher split!',
            eventId: event.id,
            reference: event.reference,
            appId: app.id,
            appName: app.name,
            source,
            grossAmountUsd: split.grossAmountUsd,
            mavulyFeeUsd: split.platformFeeUsd,
            developerShareUsd: split.developerShareUsd,
            splitRatio: `${split.developerPercent}% Developer / ${split.platformPercent}% Mavuly`,
        };
    }

    async getDeveloperRevenueDashboard(developerId: string) {
        const [developer, apps, events] = await Promise.all([
            this.prisma.user.findUnique({
                where: { id: developerId },
                select: {
                    escrowBalance: true,
                    apiKey: true,
                    postbackUrl: true,
                    kycStatus: true,
                    developerVerified: true,
                },
            }),
            this.prisma.developerApp.findMany({
                where: { developerId },
                orderBy: { createdAt: 'desc' },
                include: {
                    _count: { select: { revenueEvents: { where: { status: TransactionStatus.COMPLETED } } } },
                },
            }),
            this.prisma.appRevenueEvent.findMany({
                where: { developerId, status: TransactionStatus.COMPLETED },
                orderBy: { createdAt: 'desc' },
                take: 50,
                include: { app: { select: { name: true } } },
            }),
        ]);

        if (!developer) throw new NotFoundException('Developer not found');

        let totalGrossUsd = 0;
        let totalPlatformFeeUsd = 0;
        let totalDeveloperNetUsd = 0;

        const appRows = apps.map(a => {
            const gross = Number(a.grossRevenueUsd);
            const fee = Number(a.platformFeeUsd);
            const net = Number(a.developerNetUsd);
            totalGrossUsd += gross;
            totalPlatformFeeUsd += fee;
            totalDeveloperNetUsd += net;

            return {
                id: a.id,
                name: a.name,
                type: a.type,
                moderationStatus: a.moderationStatus,
                monetizationEnabled: a.moderationStatus === 'APPROVED',
                adProvider: a.adProvider,
                adsterraDirectLink: a.moderationStatus === 'APPROVED' ? a.adsterraDirectLink : null,
                adsterraScriptUrl: a.moderationStatus === 'APPROVED' ? a.adsterraScriptUrl : null,
                developerSharePercent: Math.round(Number(a.revenueSharePercent) * 100),
                mavulyFeePercent: Math.round((1 - Number(a.revenueSharePercent)) * 100),
                grossRevenueUsd: Number(gross.toFixed(2)),
                mavulyFeeUsd: Number(fee.toFixed(2)),
                developerNetUsd: Number(net.toFixed(2)),
                completedTransactions: a._count.revenueEvents,
            };
        });

        return {
            splitModel: {
                developerPercent: 70,
                mavulyPercent: 30,
            },
            withdrawableUsd: Number(developer.escrowBalance),
            kycStatus: developer.kycStatus,
            developerVerified: developer.developerVerified,
            hasApiKey: Boolean(developer.apiKey),
            postbackUrl: developer.postbackUrl,
            totals: {
                grossRevenueUsd: Number(totalGrossUsd.toFixed(2)),
                mavulyFeeUsd: Number(totalPlatformFeeUsd.toFixed(2)),
                developerNetUsd: Number(totalDeveloperNetUsd.toFixed(2)),
            },
            apps: appRows,
            recentEvents: events.map(e => ({
                id: e.id,
                appId: e.appId,
                appName: e.app?.name || 'App',
                source: e.source,
                reference: e.reference,
                currency: e.currency,
                originalAmount: Number(e.originalAmount),
                grossAmountUsd: Number(e.grossAmountUsd),
                mavulyFeeUsd: Number(e.platformFeeUsd),
                developerShareUsd: Number(e.developerShareUsd),
                playerEmail: e.playerEmail,
                itemId: e.itemId,
                description: e.description,
                createdAt: e.createdAt,
            })),
        };
    }

    async getTransactionHistory(userId: string) {
        const transactions = await this.prisma.transaction.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                amount: true,
                type: true,
                status: true,
                description: true,
                createdAt: true,
            },
        });
        return transactions.map((tx) => {
            const isPositive = ['REWARD', 'PVP_WIN', 'REFERRAL_BONUS'].includes(tx.type);

            return {
                id: tx.id,
                date: tx.createdAt,
                description: tx.description || tx.type,
                amount: isPositive ? Number(tx.amount) : -Number(tx.amount),
                status: tx.status,
                type: tx.type,
            };
        });
    }

    async handleFlutterwaveWebhook(signature: string, payload: any) {
        const secretHash = this.configService.get<string>('FLUTTERWAVE_WEBHOOK_SECRET');
        if (signature !== secretHash) {
            throw new BadRequestException('Invalid webhook signature');
        }

        if (payload.event === 'charge.completed' && payload.data.status === 'successful') {
            const amountPaid = Number(payload.data.amount);
            const currency = payload.data.currency || 'USD';
            const userEmail = payload.data.customer.email;
            const txRef: string = payload.data.tx_ref;

            if (txRef.startsWith('APP-PAY-')) {
                const pendingEvent = await this.prisma.appRevenueEvent.findUnique({
                    where: { reference: txRef },
                    include: {
                        app: {
                            include: { developer: true },
                        },
                    },
                });

                if (!pendingEvent) return { status: 'ignored', message: 'App payment reference not found' };
                if (pendingEvent.status === TransactionStatus.COMPLETED) {
                    return { message: 'App payment already processed' };
                }

                const liveRate = currency === 'NGN' ? await this.getLiveExchangeRate() : 1;
                const grossAmountUsd = currency === 'NGN' ? amountPaid / liveRate : amountPaid;
                const split = this.calculateRevenueSplit(grossAmountUsd, Number(pendingEvent.app.revenueSharePercent));

                const completedEvent = await this.prisma.$transaction(async (tx) => {
                    const updated = await tx.appRevenueEvent.update({
                        where: { id: pendingEvent.id },
                        data: {
                            currency,
                            originalAmount: amountPaid,
                            grossAmountUsd: split.grossAmountUsd,
                            platformFeeUsd: split.platformFeeUsd,
                            developerShareUsd: split.developerShareUsd,
                            status: TransactionStatus.COMPLETED,
                            metadata: payload.data,
                        },
                    });

                    await tx.developerApp.update({
                        where: { id: pendingEvent.appId },
                        data: {
                            grossRevenueUsd: { increment: split.grossAmountUsd },
                            platformFeeUsd: { increment: split.platformFeeUsd },
                            developerNetUsd: { increment: split.developerShareUsd },
                        },
                    });

                    await tx.user.update({
                        where: { id: pendingEvent.developerId },
                        data: {
                            escrowBalance: { increment: split.developerShareUsd },
                        },
                    });

                    await tx.transaction.create({
                        data: {
                            userId: pendingEvent.developerId,
                            amount: split.developerShareUsd,
                            type: TransactionType.REWARD,
                            status: TransactionStatus.COMPLETED,
                            reference: `DEV-SHARE-${txRef}`,
                            description: `${split.developerPercent}% Developer Share for ${pendingEvent.app.name} (Gross $${split.grossAmountUsd.toFixed(2)})`,
                        },
                    });

                    await tx.transaction.create({
                        data: {
                            userId: pendingEvent.developerId,
                            amount: split.platformFeeUsd,
                            type: TransactionType.PLATFORM_PROFIT,
                            status: TransactionStatus.COMPLETED,
                            reference: `MAV-FEE-${txRef}`,
                            description: `${split.platformPercent}% Mavuly Publisher Fee for ${pendingEvent.app.name}`,
                        },
                    });

                    await tx.escrowTransaction.create({
                        data: {
                            developerId: pendingEvent.developerId,
                            amount: split.developerShareUsd,
                            type: 'RELEASE',
                            status: 'COMPLETED',
                            reference: `REV-REL-${txRef}`,
                            metadata: payload.data,
                        },
                    });

                    await tx.notification.create({
                        data: {
                            userId: pendingEvent.developerId,
                            message: `💸 New in-app purchase on ${pendingEvent.app.name}! You earned $${split.developerShareUsd.toFixed(2)} (${split.developerPercent}% share) from $${split.grossAmountUsd.toFixed(2)} gross.`,
                        },
                    });

                    return updated;
                });

                await this.deliverDeveloperPostback(pendingEvent.app.developer, completedEvent);

                return { status: 'success', split };
            }

            const existingTx = await this.prisma.escrowTransaction.findUnique({
                where: { reference: txRef }
            });
            if (existingTx && existingTx.status === 'COMPLETED') {
                return { message: 'Transaction already processed' };
            }

            const developer = existingTx
                ? await this.prisma.user.findUnique({ where: { id: existingTx.developerId } })
                : await this.prisma.user.findUnique({ where: { email: userEmail } });

            if (!developer) throw new NotFoundException('Developer not found for this payment');

            const liveRate = currency === 'NGN' ? await this.getLiveExchangeRate() : 1;
            const depositUsd = currency === 'NGN' ? Number((amountPaid / liveRate).toFixed(2)) : amountPaid;

            await this.prisma.$transaction(async (tx) => {
                await tx.user.update({
                    where: { id: developer.id },
                    data: { escrowBalance: { increment: depositUsd } }
                });

                await tx.escrowTransaction.upsert({
                    where: { reference: txRef },
                    update: {
                        amount: depositUsd,
                        status: 'COMPLETED',
                        metadata: payload.data,
                    },
                    create: {
                        developerId: developer.id,
                        amount: depositUsd,
                        type: 'DEPOSIT',
                        status: 'COMPLETED',
                        reference: txRef,
                        metadata: payload.data,
                    }
                });
            });

            return { status: 'success' };
        }
        return { status: 'ignored' };
    }

    async getEscrowHistory(developerId: string) {
        return this.prisma.escrowTransaction.findMany({
            where: { developerId },
            orderBy: { createdAt: 'desc' }
        });
    }

    async getDeveloperBilling(developerId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: developerId } });
        if (!user) throw new NotFoundException('Developer not found');

        const campaigns = await this.prisma.campaign.findMany({
            where: { developerId },
            orderBy: { createdAt: 'desc' }
        });

        const history = await this.prisma.escrowTransaction.findMany({
            where: { developerId },
            orderBy: { createdAt: 'desc' }
        });

        const campaignRows = campaigns.map(c => {
            const rewards = Number(c.totalBudget);
            const fee = Number((rewards * Number(c.platformFeePercent)).toFixed(2));
            return {
                id: c.id,
                title: c.title,
                status: c.status.toLowerCase(),
                rewards,
                fee,
                total: Number((rewards + fee).toFixed(2))
            };
        });

        const historyRows = history.map(h => ({
            id: h.id,
            date: h.createdAt,
            type: h.type.toLowerCase(),
            description: `${h.type} (${h.reference})`,
            amount: Number(h.amount),
            status: h.status.toLowerCase()
        }));

        return {
            escrowBalance: Number(user.escrowBalance),
            campaigns: campaignRows,
            history: historyRows
        };
    }

    async initializeDepositCheckout(developerId: string, amount: number, redirectUrl?: string) {
        if (!amount || amount <= 0) throw new BadRequestException('Amount must be greater than 0');

        const user = await this.prisma.user.findUnique({ where: { id: developerId } });
        if (!user) throw new NotFoundException('Developer not found');

        const txRef = `ESC-DEP-${Date.now()}-${uuidv4().substring(0, 8)}`;
        const secretKey = this.configService.get<string>('FLUTTERWAVE_SECRET_KEY');

        await this.prisma.escrowTransaction.create({
            data: {
                developerId,
                amount,
                type: 'DEPOSIT',
                status: 'PENDING',
                reference: txRef,
            }
        });

        try {
            const response = await axios.post(
                `${this.FLW_BASE_URL}/payments`,
                {
                    tx_ref: txRef,
                    amount,
                    currency: 'USD',
                    redirect_url: redirectUrl || 'https://mavuly.com/developer/billing',
                    customer: {
                        email: user.email,
                        name: user.studioName || user.name || 'Mavuly Developer'
                    },
                    customizations: {
                        title: 'Mavuly Escrow Deposit',
                        description: 'Fund developer escrow wallet'
                    }
                },
                { headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' } }
            );

            return {
                checkoutUrl: response.data?.data?.link,
                txRef,
                escrowBalance: Number(user.escrowBalance)
            };
        } catch (e) {
            const error = e as any;
            throw new InternalServerErrorException(
                `Could not initialize payment link: ${error.response?.data?.message || error.message}`
            );
        }
    }
}
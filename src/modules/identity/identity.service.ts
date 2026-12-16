import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import * as crypto from 'crypto';

@Injectable()
export class IdentityService {
    constructor(private prisma: PrismaService) { }

    async getProfile(userId: string) {
        const [user, winnerEntry] = await Promise.all([
            this.prisma.user.findUnique({
                where: { id: userId },
                select: {
                    id: true,
                    email: true,
                    role: true,
                    accountType: true,
                    name: true,
                    studioName: true,
                    phone: true,
                    country: true,
                    dob: true,
                    notifications: true,
                    legalName: true,
                    bankName: true,
                    accountNumber: true,
                    accountName: true,
                    withdrawalVerified: true,
                    developerVerified: true,
                    kycStatus: true,
                    bankAccount: true,
                    coinBalance: true,
                    escrowBalance: true,
                    createdAt: true,
                    isEmailVerified: true,
                    referralCode: true,
                    referredById: true,
                    referredBy: {
                        select: {
                            id: true,
                            name: true,
                            studioName: true,
                            referralCode: true,
                        },
                    },
                    businessDocUrl: true,
                    idDocUrl: true,
                    addressDocUrl: true,
                    apiKey: true,
                    apiSecret: true,
                    postbackUrl: true,
                },
            }),
            this.prisma.hackathonEntry.findFirst({
                where: { userId, isWinner: true },
                select: { id: true, winnerRank: true, prizeAmountNgn: true, prizeStatus: true },
            }),
        ]);

        if (!user) throw new NotFoundException('User profile not found');
        return {
            ...user,
            isHackathonWinner: Boolean(winnerEntry),
            winnerRank: winnerEntry?.winnerRank ?? null,
            referralLink: user.referralCode ? `https://mavuly.com/register?ref=${user.referralCode}` : null,
            approvalNotice:
                user.accountType === 'DEVELOPER' && !user.developerVerified
                    ? 'Your Developer account is pending verification. Verify your bank account or wait for admin approval to unlock full publishing & monetization.'
                    : null,
        };
    }

    async updateProfile(userId: string, dto: UpdateProfileDto) {
        const updateData: any = { ...dto };
        if (dto.dob) {
            updateData.dob = new Date(dto.dob);
        }
        return this.prisma.user.update({
            where: { id: userId },
            data: updateData,
            select: {
                id: true,
                name: true,
                studioName: true,
                phone: true,
                country: true,
                dob: true,
                notifications: true,
            },
        });
    }

    async claimDailyReward(userId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user) throw new NotFoundException('User not found');

        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);

        if (user.lastDailyClaim) {
            const lastClaimDate = new Date(user.lastDailyClaim);
            lastClaimDate.setUTCHours(0, 0, 0, 0);

            if (lastClaimDate.getTime() === today.getTime()) {
                throw new ForbiddenException('You have already claimed your daily reward today. Come back tomorrow!');
            }
        }

        return this.prisma.$transaction(async (tx) => {
            const updatedUser = await tx.user.update({
                where: { id: userId },
                data: {
                    coinBalance: { increment: 20 },
                    lastDailyClaim: new Date(),
                },
                select: { coinBalance: true, lastDailyClaim: true },
            });

            await tx.transaction.create({
                data: {
                    userId,
                    amount: 20,
                    type: 'REWARD',
                    status: 'COMPLETED',
                    reference: `DAILY-${Date.now()}-${userId}`,
                    description: 'Daily login bonus',
                },
            });

            return {
                message: 'Daily reward claimed successfully!',
                coinsAwarded: 20,
                newBalance: updatedUser.coinBalance,
            };
        });
    }

    async getWalletBalances(userId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user) throw new NotFoundException('User not found');
        const availableCoins = user.coinBalance;
        const availableUsd = Number(user.escrowBalance || 0);
        const pendingAgg = await this.prisma.transaction.aggregate({
            where: { userId, status: 'PENDING', type: 'WITHDRAWAL' },
            _sum: { amount: true }
        });
        const pendingUsd = Number(pendingAgg._sum?.amount || 0);
        const lifetimeAgg = await this.prisma.transaction.aggregate({
            where: { userId, type: { in: ['REWARD', 'PVP_WIN', 'REFERRAL_BONUS'] }, status: 'COMPLETED' },
            _sum: { amount: true }
        });
        const lifetimeCoins = Number(lifetimeAgg._sum?.amount || 0);

        return {
            availableCoins,
            availableUsd,
            pendingUsd,
            lifetimeCoins
        };
    }

    private readonly QUEST_DEFS = {
        daily_debut: { id: 'daily_debut', title: 'Daily Debut', desc: 'Play 1 match of any game today.', field: 'matchesPlayedToday', target: 1, reward: 15 },
        math_sprint: { id: 'math_sprint', title: 'Math Sprint', desc: 'Complete 2 matches of Math Duel today.', field: 'mathMatchesToday', target: 2, reward: 25 },
        memory_master: { id: 'memory_master', title: 'Memory Master', desc: 'Finish 1 match of Tile Match today.', field: 'tileMatchesToday', target: 1, reward: 20 },
        arcade_champion: { id: 'arcade_champion', title: 'Arcade Champion', desc: 'Play 5 total matches across any game mode.', field: 'matchesPlayedToday', target: 5, reward: 50 },
    };

    async getDailyQuests(userId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user) throw new NotFoundException('User not found');

        const today = new Date().toISOString().slice(0, 10);

        const activeToday = user.lastStreakDate === today;
        const claimsToday = user.questClaimsDate === today ? user.questClaims : [];

        const quests = Object.values(this.QUEST_DEFS).map((q) => {
            const currentProgress = activeToday ? (user[q.field as keyof typeof user] as number || 0) : 0;
            return {
                id: q.id,
                title: q.title,
                description: q.desc,
                target: q.target,
                reward: q.reward,
                progress: Math.min(currentProgress, q.target),
                isCompleted: currentProgress >= q.target,
                isClaimed: claimsToday.includes(q.id),
            };
        });

        return quests;
    }

    async claimQuest(userId: string, questId: string) {
        const quest = this.QUEST_DEFS[questId as keyof typeof this.QUEST_DEFS];
        if (!quest) throw new BadRequestException('Invalid quest ID');

        return this.prisma.$transaction(async (tx) => {
            const user = await tx.user.findUnique({ where: { id: userId } });
            if (!user) throw new NotFoundException('User not found');

            const today = new Date().toISOString().slice(0, 10);
            const claimsToday = user.questClaimsDate === today ? user.questClaims : [];

            if (claimsToday.includes(questId)) {
                throw new ConflictException('Quest already claimed today.');
            }

            const activeToday = user.lastStreakDate === today;
            const progress = activeToday ? (user[quest.field as keyof typeof user] as number || 0) : 0;

            if (progress < quest.target) {
                throw new BadRequestException('Quest not yet completed.');
            }

            const updatedClaims = user.questClaimsDate === today ? [...user.questClaims, questId] : [questId];

            const updatedUser = await tx.user.update({
                where: { id: userId },
                data: {
                    coinBalance: { increment: quest.reward },
                    questClaimsDate: today,
                    questClaims: updatedClaims,
                },
            });

            await tx.transaction.create({
                data: {
                    userId,
                    amount: quest.reward,
                    type: 'REWARD',
                    status: 'COMPLETED',
                    reference: `QUEST-${questId}-${Date.now()}`,
                    description: `Quest reward: ${quest.title}`,
                },
            });

            return {
                message: 'Quest reward claimed.',
                coinsAwarded: quest.reward,
                newBalance: updatedUser.coinBalance,
            };
        });
    }

    async lookupReferrerByCode(code: string) {
        if (!code || !code.trim()) {
            throw new BadRequestException('Referral code is required');
        }

        const normalizedCode = code.trim().toUpperCase();
        const referrer = await this.prisma.user.findUnique({
            where: { referralCode: normalizedCode },
            select: {
                id: true,
                name: true,
                studioName: true,
                accountType: true,
                referralCode: true,
            },
        });

        if (!referrer) {
            throw new NotFoundException('Invalid referral code');
        }

        return {
            valid: true,
            referralCode: referrer.referralCode,
            referrerName: referrer.studioName || referrer.name || 'Mavuly Member',
            studioName: referrer.studioName,
            accountType: referrer.accountType,
            inviteeBonusCoins: 50,
        };
    }

    async applyReferralCode(userId: string, referralCode: string) {
        if (!referralCode || !referralCode.trim()) {
            throw new BadRequestException('Referral code is required');
        }

        const normalizedCode = referralCode.trim().toUpperCase();
        const [user, referrer] = await Promise.all([
            this.prisma.user.findUnique({ where: { id: userId } }),
            this.prisma.user.findUnique({ where: { referralCode: normalizedCode } }),
        ]);

        if (!user) throw new NotFoundException('User not found');
        if (user.referredById) throw new ConflictException('You have already linked a referrer.');
        if (!referrer) throw new NotFoundException('Invalid referral code');
        if (referrer.id === userId) throw new BadRequestException('You cannot refer yourself.');

        await this.prisma.user.update({
            where: { id: userId },
            data: { referredById: referrer.id },
        });

        let coinsAwarded = 0;
        if (user.isEmailVerified) {
            const referrerTxRef = `REF-${user.id}`;
            const inviteeTxRef = `REF-WELCOME-${user.id}`;
            const existingTx = await this.prisma.transaction.findUnique({ where: { reference: referrerTxRef } });

            if (!existingTx) {
                await this.prisma.$transaction([
                    this.prisma.user.update({
                        where: { id: referrer.id },
                        data: { coinBalance: { increment: 100 } },
                    }),
                    this.prisma.transaction.create({
                        data: {
                            userId: referrer.id,
                            amount: 100,
                            type: 'REFERRAL_BONUS',
                            status: 'COMPLETED',
                            reference: referrerTxRef,
                            description: `Referral bonus for inviting ${user.name || user.email}`,
                        },
                    }),
                    this.prisma.notification.create({
                        data: {
                            userId: referrer.id,
                            message: `🎉 ${user.name || user.email} linked your referral code! You earned +100 KudiCoins.`,
                        },
                    }),
                    this.prisma.user.update({
                        where: { id: user.id },
                        data: { coinBalance: { increment: 50 } },
                    }),
                    this.prisma.transaction.create({
                        data: {
                            userId: user.id,
                            amount: 50,
                            type: 'REFERRAL_BONUS',
                            status: 'COMPLETED',
                            reference: inviteeTxRef,
                            description: `Referral welcome bonus from ${referrer.studioName || referrer.name || 'referrer'}`,
                        },
                    }),
                    this.prisma.notification.create({
                        data: {
                            userId: user.id,
                            message: `🎁 Welcome bonus! You earned +50 KudiCoins for linking ${referrer.studioName || referrer.name || 'a friend'}'s referral code.`,
                        },
                    }),
                ]);
                coinsAwarded = 50;
            }
        }

        return {
            success: true,
            message: coinsAwarded > 0
                ? `Successfully linked to ${referrer.studioName || referrer.name || 'referrer'}! You received +50 KudiCoins.`
                : `Successfully linked to ${referrer.studioName || referrer.name || 'referrer'}! Verify your email to unlock your +50 KudiCoins bonus.`,
            coinsAwarded,
            referredBy: {
                id: referrer.id,
                name: referrer.name,
                studioName: referrer.studioName,
                referralCode: referrer.referralCode,
            },
        };
    }

    async getReferralStats(userId: string) {
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            include: {
                referredBy: {
                    select: { id: true, name: true, studioName: true, referralCode: true }
                },
                referrals: {
                    orderBy: { createdAt: 'desc' },
                    select: { id: true, name: true, createdAt: true, isEmailVerified: true }
                }
            }
        });

        if (!user) throw new NotFoundException('User not found');

        const earningsAgg = await this.prisma.transaction.aggregate({
            where: { userId, type: 'REFERRAL_BONUS', status: 'COMPLETED' },
            _sum: { amount: true }
        });
        const earnings = Number(earningsAgg._sum?.amount || 0);

        const activeReferrals = user.referrals.filter((r) => r.isEmailVerified).length;

        const history = user.referrals.map((r) => ({
            id: r.id,
            name: r.name,
            date: r.createdAt,
            reward: 100,
            status: r.isEmailVerified ? 'Completed' : 'Pending Verification'
        }));

        return {
            referralCode: user.referralCode,
            referralLink: user.referralCode ? `https://mavuly.com/register?ref=${user.referralCode}` : null,
            referredBy: user.referredBy || null,
            referrerRewardCoins: 100,
            inviteeRewardCoins: 50,
            totalReferrals: user.referrals.length,
            activeReferrals,
            earnings,
            history
        };
    }

    async getNotifications(userId: string) {
        const notifications = await this.prisma.notification.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' }
        });

        const unreadCount = notifications.filter(n => !n.isRead).length;

        return { unreadCount, notifications };
    }

    async markNotificationsRead(userId: string) {
        await this.prisma.notification.updateMany({
            where: { userId, isRead: false },
            data: { isRead: true }
        });
        return { message: 'All notifications marked as read' };
    }

    async uploadKybDocuments(userId: string, dto: { businessDocUrl?: string; idDocUrl?: string; addressDocUrl?: string }) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user || user.accountType !== 'DEVELOPER') {
            throw new ForbiddenException('Only developers can upload KYB documents');
        }

        await this.prisma.user.update({
            where: { id: userId },
            data: {
                businessDocUrl: dto.businessDocUrl || user.businessDocUrl,
                idDocUrl: dto.idDocUrl || user.idDocUrl,
                addressDocUrl: dto.addressDocUrl || user.addressDocUrl,
                kycStatus: 'PENDING'
            }
        });

        return { message: 'Documents uploaded successfully. Pending admin verification.' };
    }

    private formatDeveloperApp(app: any, dev: any) {
        const isApproved = app.moderationStatus === 'APPROVED';
        return {
            id: app.id,
            name: app.name,
            studioName: dev?.studioName || dev?.name || null,
            productType: app.type.toLowerCase(),
            version: app.version,
            category: app.category,
            description: app.description,
            repoUrl: app.repoUrl,
            apkUrl: app.apkUrl,
            playUrl: app.playUrl,
            iconUrl: app.iconUrl,
            screenshots: app.screenshots || [],
            hostingStatus: app.hostingStatus,
            playStoreUrl: app.playStoreUrl,
            appStoreUrl: app.appStoreUrl,
            isHackathonWinnerApp: app.isHackathonWinnerApp,
            moderationStatus: app.moderationStatus.toLowerCase(),
            moderationNotes: app.moderationNotes,
            monetizationEnabled: isApproved,
            sdkConfigEndpoint: `https://api.mavuly.com/api/v1/ledger/sdk/config/${app.id}`,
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
            revenue: {
                developerSharePercent: Math.round(Number(app.revenueSharePercent || 0.7) * 100),
                mavulyFeePercent: Math.round((1 - Number(app.revenueSharePercent || 0.7)) * 100),
                grossRevenueUsd: Number(app.grossRevenueUsd || 0),
                mavulyFeeUsd: Number(app.platformFeeUsd || 0),
                developerNetUsd: Number(app.developerNetUsd || 0),
            },
        };
    }

    async registerDeveloperApp(developerId: string, dto: { name: string; productType?: string; type?: string; version?: string; description?: string }) {
        const dev = await this.prisma.user.findUnique({ where: { id: developerId } });
        const app = await this.prisma.developerApp.create({
            data: {
                developerId,
                name: dto.name,
                type: dto.productType || dto.type || 'App',
                version: dto.version,
                description: dto.description,
                moderationStatus: 'PENDING',
            }
        });

        return {
            ...this.formatDeveloperApp(app, dev),
            message: 'App submitted successfully! Pending Mavuly team approval and Adsterra monetization setup.',
        };
    }

    async getDeveloperApps(developerId: string) {
        const dev = await this.prisma.user.findUnique({ where: { id: developerId } });
        const apps = await this.prisma.developerApp.findMany({
            where: { developerId },
            orderBy: { createdAt: 'desc' }
        });

        return apps.map(app => this.formatDeveloperApp(app, dev));
    }

    async getDeveloperAppById(developerId: string, appId: string) {
        const dev = await this.prisma.user.findUnique({ where: { id: developerId } });
        const app = await this.prisma.developerApp.findFirst({
            where: { id: appId, developerId }
        });
        if (!app) throw new NotFoundException('App not found');

        return this.formatDeveloperApp(app, dev);
    }

    async generateApiKeys(userId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user || user.accountType !== 'DEVELOPER') {
            throw new ForbiddenException('Only developers can generate API keys');
        }

        const apiKey = `pk_live_${crypto.randomBytes(16).toString('hex')}`;
        const apiSecret = `sk_live_${crypto.randomBytes(24).toString('hex')}`;

        await this.prisma.user.update({
            where: { id: userId },
            data: { apiKey, apiSecret }
        });

        return {
            message: 'API Keys generated successfully',
            apiKey,
            apiSecret,
            embedSnippet: `<script src="https://mavuly.com/sdk.js" data-api-key="${apiKey}"></script>`
        };
    }

    async claimAdRefill(userId: string) {
        const REWARD = 25;

        return this.prisma.$transaction(async (tx) => {
            const user = await tx.user.findUnique({ where: { id: userId } });
            if (!user) throw new NotFoundException('User not found');
            const updatedUser = await tx.user.update({
                where: { id: userId },
                data: {
                    coinBalance: { increment: REWARD },
                    lastAdRefillAt: new Date(),
                },
            });

            await tx.transaction.create({
                data: {
                    userId,
                    amount: REWARD,
                    type: 'REWARD',
                    status: 'COMPLETED',
                    reference: `AD-REFILL-${Date.now()}-${userId}`,
                    description: 'Watched Adsterra Ad Refill',
                },
            });

            return {
                success: true,
                message: 'Ad reward claimed!',
                reward: REWARD,
                newBalance: updatedUser.coinBalance
            };
        });
    }

    async updatePostbackUrl(userId: string, postbackUrl: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user || user.accountType !== 'DEVELOPER') {
            throw new ForbiddenException('Only developers can set a postback URL');
        }

        await this.prisma.user.update({
            where: { id: userId },
            data: { postbackUrl }
        });

        return { message: 'Postback URL saved successfully', postbackUrl };
    }
}
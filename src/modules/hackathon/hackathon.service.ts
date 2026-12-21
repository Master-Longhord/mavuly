import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { v4 as uuidv4 } from 'uuid';
import * as crypto from 'crypto';
import { MailService } from '../mail/mail.service';

const ALLOWED_UPLOADS: Record<string, string> = {
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'application/pdf': 'pdf',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-powerpoint': 'ppt',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/vnd.android.package-archive': 'apk',
    'application/octet-stream': 'apk',
    'application/zip': 'zip',
    'application/x-zip-compressed': 'zip',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
};

const BOT_USER_AGENT_REGEX = /(curl|postman|insomnia|python-requests|aiohttp|httpx|go-http-client|node-fetch|axios|scrapy|bot|spider|crawler|headless)/i;
const DISPOSABLE_EMAIL_DOMAINS = new Set([
    'mailinator.com',
    'tempmail.com',
    'temp-mail.org',
    '10minutemail.com',
    'yopmail.com',
    'guerrillamail.com',
    'sharklasers.com',
    'trashmail.com',
    'getnada.com',
    'maildrop.cc',
]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class HackathonService {
    private s3Client: S3Client;

    constructor(
        private prisma: PrismaService,
        private configService: ConfigService,
        private mailService: MailService,
    ) {
        let endpoint = this.configService.get<string>('MINIO_ENDPOINT');
        if (endpoint && endpoint.endsWith('/')) {
            endpoint = endpoint.slice(0, -1);
        }

        this.s3Client = new S3Client({
            region: 'us-east-1',
            endpoint: endpoint,
            forcePathStyle: true,
            credentials: {
                accessKeyId: this.configService.get<string>('MINIO_ACCESS_KEY')!,
                secretAccessKey: this.configService.get<string>('MINIO_SECRET_KEY')!,
            },
        });
    }

    private isValidRealEmail(rawEmail: string, developerEmail?: string | null): boolean {
        if (!rawEmail || typeof rawEmail !== 'string') return false;
        const email = rawEmail.trim().toLowerCase();
        if (email.length > 254 || !EMAIL_REGEX.test(email)) return false;
        if (developerEmail && email === developerEmail.trim().toLowerCase()) return false;
        const domain = email.split('@')[1];
        if (!domain || DISPOSABLE_EMAIL_DOMAINS.has(domain)) return false;
        return true;
    }

    private async ensureDeveloperApiKey(userId: string): Promise<string> {
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            select: { apiKey: true },
        });

        if (user?.apiKey) return user.apiKey;

        const apiKey = `pk_live_${crypto.randomBytes(16).toString('hex')}`;
        const apiSecret = `sk_live_${crypto.randomBytes(24).toString('hex')}`;

        await this.prisma.user.update({
            where: { id: userId },
            data: { apiKey, apiSecret },
        });

        return apiKey;
    }

    private async ensureHackathonWinner(userId: string) {
        const winningEntry = await this.prisma.hackathonEntry.findFirst({
            where: { userId, isWinner: true },
            orderBy: { createdAt: 'desc' },
        });

        if (!winningEntry) {
            throw new ForbiddenException('Access restricted to official Mavuly Hackathon Winners.');
        }

        return winningEntry;
    }

    private async resolveDeveloperByAppKey(appKey: string) {
        if (!appKey || !appKey.trim()) {
            throw new BadRequestException('Missing appKey');
        }
        const cleaned = appKey.trim();

        const user = await this.prisma.user.findFirst({
            where: {
                OR: [
                    { apiKey: cleaned },
                    { referralCode: cleaned.toUpperCase() },
                    { id: cleaned },
                ],
            },
            select: {
                id: true,
                name: true,
                studioName: true,
                email: true,
                apiKey: true,
                referralCode: true,
                hackathonEntries: {
                    orderBy: { createdAt: 'desc' },
                    take: 1,
                },
            },
        });

        if (!user) {
            throw new NotFoundException('Invalid appKey.');
        }

        return user;
    }

    private async saveDeveloperLeadAndSendInvite(
        developer: {
            id: string;
            name: string | null;
            studioName?: string | null;
            email?: string | null;
            referralCode: string | null;
            hackathonEntries?: { projectName: string }[];
        },
        rawEmail: string,
        rawName: string | null,
        source: string,
        sendInviteImmediately: boolean = true,
    ): Promise<boolean> {
        if (!this.isValidRealEmail(rawEmail, developer.email)) {
            return false;
        }

        const cleanEmail = rawEmail.trim().toLowerCase();
        const cleanName = rawName ? rawName.trim().slice(0, 80) : null;

        const existingLead = await this.prisma.hackathonDeveloperLead.findUnique({
            where: {
                unique_developer_lead_email: {
                    developerId: developer.id,
                    email: cleanEmail,
                },
            },
        });

        if (existingLead) {
            return false;
        }

        const lead = await this.prisma.hackathonDeveloperLead.create({
            data: {
                developerId: developer.id,
                email: cleanEmail,
                name: cleanName,
                source,
                inviteSent: false,
            },
        });

        if (sendInviteImmediately) {
            const projectName = developer.hackathonEntries?.[0]?.projectName || 'a Mavuly Hackathon Game';
            const devDisplayName = developer.studioName || developer.name || 'a Mavuly Developer';
            try {
                await this.mailService.sendPlayerMavulyInviteEmail(
                    cleanEmail,
                    cleanName,
                    projectName,
                    devDisplayName,
                    developer.referralCode,
                );
                await this.prisma.hackathonDeveloperLead.update({
                    where: { id: lead.id },
                    data: { inviteSent: true, inviteSentAt: new Date() },
                });
            } catch (err) {
                console.error(`Failed to send invite email to lead ${cleanEmail}:`, err);
            }
        }

        return true;
    }

    private async getDeveloperTelemetryCounts(developerId: string) {
        const [sessions, leadsCount] = await Promise.all([
            this.prisma.hackathonAppSession.findMany({
                where: { developerId },
                select: {
                    deviceId: true,
                    isVerified: true,
                    isFlaggedBot: true,
                },
            }),
            this.prisma.hackathonDeveloperLead.count({
                where: { developerId },
            }),
        ]);

        const verifiedDevices = new Set<string>();
        let verifiedSessions = 0;
        let flaggedBotAttempts = 0;

        for (const s of sessions) {
            if (s.isFlaggedBot) {
                flaggedBotAttempts++;
            } else if (s.isVerified) {
                verifiedDevices.add(s.deviceId);
                verifiedSessions++;
            }
        }

        const uniqueVerifiedAppUsers = Math.max(verifiedDevices.size, leadsCount);

        return {
            uniqueVerifiedAppUsers,
            verifiedDeviceUsers: verifiedDevices.size,
            verifiedPlayerEmailsCount: leadsCount,
            verifiedSessions,
            verifiedAppSessions: verifiedSessions,
            flaggedBotAttempts,
        };
    }

    async setHackathonWinnerStatus(
        entryId: string,
        dto: {
            isWinner: boolean;
            winnerRank?: number;
            prizeAmountNgn?: number;
            prizeStatus?: 'PENDING' | 'PROCESSING' | 'PAID';
            featuredOnDonnela?: boolean;
            sendEmail?: boolean;
            dashboardUrl?: string;
        },
    ) {
        const entry = await this.prisma.hackathonEntry.findUnique({
            where: { id: entryId },
            include: { user: true },
        });
        if (!entry) throw new NotFoundException('Hackathon submission not found');

        const updatedEntry = await this.prisma.hackathonEntry.update({
            where: { id: entryId },
            data: {
                isWinner: dto.isWinner,
                winnerRank: dto.isWinner ? (dto.winnerRank ?? entry.winnerRank ?? 1) : null,
                prizeAmountNgn: dto.prizeAmountNgn !== undefined ? dto.prizeAmountNgn : entry.prizeAmountNgn,
                prizeStatus: dto.prizeStatus ?? entry.prizeStatus,
                featuredOnDonnela: dto.featuredOnDonnela !== undefined ? dto.featuredOnDonnela : entry.featuredOnDonnela,
            },
        });

        let emailSent = false;
        if (dto.isWinner) {
            await this.ensureDeveloperApiKey(entry.userId);
            await this.prisma.user.update({
                where: { id: entry.userId },
                data: { developerVerified: true },
            });

            const rankLabel = updatedEntry.winnerRank ? `#${updatedEntry.winnerRank}` : 'a Winner';
            await this.prisma.notification.create({
                data: {
                    userId: entry.userId,
                    message: `🏆 Congratulations! "${entry.projectName}" has been selected as ${rankLabel} in the Mavuly Hackathon 2026! Your exclusive Winner Publisher Dashboard is now unlocked.`,
                },
            });

            if (dto.sendEmail !== false) {
                await this.mailService.sendHackathonWinnerEmail(
                    entry.user.email,
                    entry.user.studioName || entry.user.name || 'Developer',
                    updatedEntry.projectName,
                    updatedEntry.winnerRank,
                    dto.dashboardUrl || 'https://mavuly.com/winner-dashboard',
                );
                emailSent = true;
            }
        }

        return {
            success: true,
            emailSent,
            message: dto.isWinner
                ? `Crowned "${entry.projectName}" as Hackathon Winner!`
                : `Removed winner status from "${entry.projectName}".`,
            entry: {
                id: updatedEntry.id,
                projectName: updatedEntry.projectName,
                teamName: updatedEntry.teamName,
                isWinner: updatedEntry.isWinner,
                winnerRank: updatedEntry.winnerRank,
                prizeAmountNgn: updatedEntry.prizeAmountNgn ? Number(updatedEntry.prizeAmountNgn) : null,
                prizeStatus: updatedEntry.prizeStatus,
                featuredOnDonnela: updatedEntry.featuredOnDonnela,
                developerEmail: entry.user.email,
            },
        };
    }

    async announceWinnersByEmail(
        winners: {
            email: string;
            winnerRank?: number;
            prizeAmountNgn?: number;
            projectName?: string;
            featuredOnDonnela?: boolean;
        }[],
        dashboardUrl: string = 'https://mavuly.com/winner-dashboard',
    ) {
        if (!Array.isArray(winners) || winners.length === 0) {
            throw new BadRequestException('Please provide a non-empty winners array.');
        }

        const results: { email: string; status: string; projectName?: string; winnerRank?: number | null }[] = [];

        for (const item of winners) {
            const cleanEmail = (item.email || '').trim().toLowerCase();
            if (!cleanEmail) continue;

            const user = await this.prisma.user.findFirst({
                where: { email: { equals: cleanEmail, mode: 'insensitive' } },
                include: {
                    hackathonEntries: {
                        orderBy: { createdAt: 'desc' },
                        take: 1,
                    },
                },
            });

            if (!user) {
                results.push({ email: cleanEmail, status: 'USER_NOT_FOUND' });
                continue;
            }

            let entry = user.hackathonEntries[0];
            if (!entry) {
                entry = await this.prisma.hackathonEntry.create({
                    data: {
                        userId: user.id,
                        teamName: user.studioName || user.name || 'Winning Team',
                        projectName: item.projectName || 'Mavuly Hackathon Winning Project',
                        description: 'Official Mavuly Hackathon 2026 Winning Entry',
                        isWinner: true,
                        winnerRank: item.winnerRank ?? null,
                        prizeAmountNgn: item.prizeAmountNgn ?? null,
                        prizeStatus: 'PAID',
                        featuredOnDonnela: item.featuredOnDonnela ?? true,
                    },
                });
            } else {
                entry = await this.prisma.hackathonEntry.update({
                    where: { id: entry.id },
                    data: {
                        projectName: item.projectName || entry.projectName,
                        isWinner: true,
                        winnerRank: item.winnerRank !== undefined ? item.winnerRank : entry.winnerRank,
                        prizeAmountNgn: item.prizeAmountNgn !== undefined ? item.prizeAmountNgn : entry.prizeAmountNgn,
                        prizeStatus: 'PAID',
                        featuredOnDonnela: item.featuredOnDonnela ?? true,
                    },
                });
            }

            await this.ensureDeveloperApiKey(user.id);
            await this.prisma.user.update({
                where: { id: user.id },
                data: { developerVerified: true },
            });

            const rankLabel = entry.winnerRank ? `#${entry.winnerRank}` : 'an Official Winner';
            await this.prisma.notification.create({
                data: {
                    userId: user.id,
                    message: `🏆 Congratulations! "${entry.projectName}" has been selected as ${rankLabel} in the Mavuly Hackathon 2026! Your Winner Dashboard is now unlocked.`,
                },
            });

            await this.mailService.sendHackathonWinnerEmail(
                user.email,
                user.studioName || user.name || 'Developer',
                entry.projectName,
                entry.winnerRank,
                dashboardUrl,
            );

            results.push({
                email: user.email,
                status: 'CROWNED_AND_EMAILED',
                projectName: entry.projectName,
                winnerRank: entry.winnerRank,
            });
        }

        return {
            success: true,
            message: 'Winner announcement & email dispatch completed.',
            totalRequested: winners.length,
            results,
        };
    }

    async broadcastEmailToAllWinners(dashboardUrl: string = 'https://mavuly.com/winner-dashboard') {
        const winningEntries = await this.prisma.hackathonEntry.findMany({
            where: { isWinner: true },
            include: { user: true },
        });

        let emailsSent = 0;
        let failed = 0;

        for (const entry of winningEntries) {
            if (!entry.user?.email) continue;
            try {
                await this.mailService.sendHackathonWinnerEmail(
                    entry.user.email,
                    entry.user.studioName || entry.user.name || 'Developer',
                    entry.projectName,
                    entry.winnerRank,
                    dashboardUrl,
                );
                emailsSent++;
            } catch (error) {
                console.error(`Failed to send winner email to ${entry.user.email}:`, error);
                failed++;
            }
        }

        return {
            success: true,
            message: 'Broadcast to all crowned winners completed.',
            totalWinners: winningEntries.length,
            emailsSent,
            failed,
        };
    }

    async getWinnerDashboard(userId: string) {
        const winningEntry = await this.ensureHackathonWinner(userId);
        const sdkAppKey = await this.ensureDeveloperApiKey(userId);

        const [user, apps, telemetry, campaignsAgg] = await Promise.all([
            this.prisma.user.findUnique({
                where: { id: userId },
                select: {
                    id: true,
                    name: true,
                    studioName: true,
                    email: true,
                    kycStatus: true,
                    withdrawalVerified: true,
                    developerVerified: true,
                    escrowBalance: true,
                    referralCode: true,
                    postbackUrl: true,
                    referrals: { select: { isEmailVerified: true } },
                },
            }),
            this.prisma.developerApp.findMany({
                where: { developerId: userId },
                orderBy: { createdAt: 'desc' },
                include: {
                    _count: { select: { revenueEvents: { where: { status: 'COMPLETED' } } } },
                },
            }),
            this.getDeveloperTelemetryCounts(userId),
            this.prisma.campaign.aggregate({
                where: { developerId: userId },
                _sum: { totalBudget: true },
            }),
        ]);

        if (!user) throw new NotFoundException('User not found');

        let grossRevenueUsd = 0;
        let mavulyFeeUsd = 0;
        let developerNetUsd = 0;

        const formattedApps = apps.map(app => {
            const gross = Number(app.grossRevenueUsd);
            const fee = Number(app.platformFeeUsd);
            const net = Number(app.developerNetUsd);
            grossRevenueUsd += gross;
            mavulyFeeUsd += fee;
            developerNetUsd += net;

            return {
                id: app.id,
                name: app.name,
                type: app.type,
                version: app.version,
                category: app.category,
                description: app.description,
                repoUrl: app.repoUrl,
                apkUrl: app.apkUrl,
                playUrl: app.playUrl,
                iconUrl: app.iconUrl,
                screenshots: app.screenshots,
                privacyPolicyUrl: app.privacyPolicyUrl,
                hostingStatus: app.hostingStatus,
                playStoreUrl: app.playStoreUrl,
                appStoreUrl: app.appStoreUrl,
                isHackathonWinnerApp: app.isHackathonWinnerApp,
                moderationStatus: app.moderationStatus,
                moderationNotes: app.moderationNotes,
                monetizationEnabled: app.moderationStatus === 'APPROVED',
                sdkConfigEndpoint: `https://api.mavuly.com/api/v1/ledger/sdk/config/${app.id}`,
                ads: app.moderationStatus === 'APPROVED'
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
                    developerSharePercent: Math.round(Number(app.revenueSharePercent) * 100),
                    mavulyFeePercent: Math.round((1 - Number(app.revenueSharePercent)) * 100),
                    grossRevenueUsd: Number(gross.toFixed(2)),
                    mavulyFeeUsd: Number(fee.toFixed(2)),
                    developerNetUsd: Number(net.toFixed(2)),
                    completedTransactions: app._count.revenueEvents,
                },
                createdAt: app.createdAt,
            };
        });

        const totalMoneySpentUsd = Number(campaignsAgg._sum?.totalBudget || 0);
        const totalReferrals = user.referrals.length;
        const verifiedReferrals = user.referrals.filter(r => r.isEmailVerified).length;
        const code = user.referralCode;

        return {
            winnerProfile: {
                entryId: winningEntry.id,
                teamName: winningEntry.teamName,
                projectName: winningEntry.projectName,
                winnerRank: winningEntry.winnerRank,
                prizeAmountNgn: winningEntry.prizeAmountNgn ? Number(winningEntry.prizeAmountNgn) : null,
                prizeStatus: winningEntry.prizeStatus,
                featuredOnDonnela: winningEntry.featuredOnDonnela,
                kycStatus: user.kycStatus,
                bankVerified: user.withdrawalVerified,
                freePublishingUnlocked: true,
            },
            sdkCredentials: {
                sdkAppKey,
                postbackUrl: user.postbackUrl,
                appLaunchLink: code ? `https://api.mavuly.com/api/v1/hackathon/launch/${code}` : null,
                referralCode: code,
                referralLink: code ? `https://mavuly.com/register?ref=${code}` : null,
            },
            stats: {
                totalUniqueUsers: telemetry.uniqueVerifiedAppUsers,
                verifiedPlayerEmailsCount: telemetry.verifiedPlayerEmailsCount,
                totalVerifiedSessions: telemetry.verifiedSessions,
                totalReferrals,
                verifiedReferrals,
                totalAppsPublished: apps.length,
                totalMoneySpentUsd: Number(totalMoneySpentUsd.toFixed(2)),
                grossRevenueUsd: Number(grossRevenueUsd.toFixed(2)),
                mavulyFeeUsd: Number(mavulyFeeUsd.toFixed(2)),
                developerNetUsd: Number(developerNetUsd.toFixed(2)),
                withdrawableUsd: Number(user.escrowBalance),
            },
            apps: formattedApps,
        };
    }

    async generateWinnerUploadPolicy(userId: string, contentType: string, requestedExtension?: string) {
        await this.ensureHackathonWinner(userId);

        let safeExt = ALLOWED_UPLOADS[contentType];
        if (contentType === 'application/octet-stream' && requestedExtension) {
            const cleanReqExt = requestedExtension.replace('.', '').toLowerCase();
            if (['apk', 'zip', 'mp4', 'webm', 'mov', 'pdf', 'png', 'jpg', 'jpeg', 'webp'].includes(cleanReqExt)) {
                safeExt = cleanReqExt;
            }
        }

        if (!safeExt) {
            throw new BadRequestException('Unsupported file format. Allowed: APK, ZIP, PNG, JPG, WEBP, MP4, WebM, MOV, PDF.');
        }

        const bucketName = this.configService.get<string>('MINIO_BUCKET_NAME')!;
        let endpoint = this.configService.get<string>('MINIO_ENDPOINT')!;
        if (endpoint.endsWith('/')) endpoint = endpoint.slice(0, -1);

        const fileKey = `winner-apps/${userId}/${uuidv4()}.${safeExt}`;

        const { url, fields } = await createPresignedPost(this.s3Client, {
            Bucket: bucketName,
            Key: fileKey,
            Conditions: [['content-length-range', 1, 524288000]],
            Fields: { 'Content-Type': contentType },
            Expires: 3600,
        });

        const finalUrl = `${endpoint}/${bucketName}/${fileKey}`;
        return {
            uploadUrl: url,
            fields,
            finalUrl,
            finalFileUrl: finalUrl,
        };
    }

    async publishWinnerApp(
        userId: string,
        dto: {
            name: string;
            type?: string;
            version?: string;
            category?: string;
            description?: string;
            repoUrl?: string;
            apkUrl?: string;
            playUrl?: string;
            iconUrl?: string;
            screenshots?: string[];
            privacyPolicyUrl?: string;
        },
    ) {
        await this.ensureHackathonWinner(userId);

        if (!dto.name || dto.name.trim().length < 2) {
            throw new BadRequestException('App name must be at least 2 characters.');
        }

        const app = await this.prisma.developerApp.create({
            data: {
                developerId: userId,
                name: dto.name.trim(),
                type: dto.type || 'Game',
                version: dto.version || '1.0.0',
                category: dto.category || 'Games',
                description: dto.description || null,
                repoUrl: dto.repoUrl || null,
                apkUrl: dto.apkUrl || null,
                playUrl: dto.playUrl || null,
                iconUrl: dto.iconUrl || null,
                screenshots: Array.isArray(dto.screenshots) ? dto.screenshots.slice(0, 8) : [],
                privacyPolicyUrl: dto.privacyPolicyUrl || null,
                hostingStatus: 'PENDING_REVIEW',
                moderationStatus: 'PENDING',
                revenueSharePercent: 0.60,
                isHackathonWinnerApp: true,
            },
        });

        return {
            success: true,
            message: 'App submitted to Mavuly Winner Publishing queue ($0 fee)! Our team will deploy it and configure monetization.',
            app,
        };
    }

    async updateWinnerApp(
        userId: string,
        appId: string,
        dto: {
            name?: string;
            type?: string;
            version?: string;
            category?: string;
            description?: string;
            repoUrl?: string;
            apkUrl?: string;
            playUrl?: string;
            iconUrl?: string;
            screenshots?: string[];
            privacyPolicyUrl?: string;
        },
    ) {
        await this.ensureHackathonWinner(userId);

        const app = await this.prisma.developerApp.findFirst({
            where: { id: appId, developerId: userId },
        });
        if (!app) throw new NotFoundException('App not found');

        const updated = await this.prisma.developerApp.update({
            where: { id: appId },
            data: {
                name: dto.name !== undefined ? dto.name.trim() : app.name,
                type: dto.type ?? app.type,
                version: dto.version ?? app.version,
                category: dto.category ?? app.category,
                description: dto.description !== undefined ? dto.description : app.description,
                repoUrl: dto.repoUrl !== undefined ? dto.repoUrl : app.repoUrl,
                apkUrl: dto.apkUrl !== undefined ? dto.apkUrl : app.apkUrl,
                playUrl: dto.playUrl !== undefined ? dto.playUrl : app.playUrl,
                iconUrl: dto.iconUrl !== undefined ? dto.iconUrl : app.iconUrl,
                screenshots: Array.isArray(dto.screenshots) ? dto.screenshots.slice(0, 8) : app.screenshots,
                privacyPolicyUrl: dto.privacyPolicyUrl !== undefined ? dto.privacyPolicyUrl : app.privacyPolicyUrl,
            },
        });

        return {
            success: true,
            message: 'Winner app updated successfully!',
            app: updated,
        };
    }

    async renderOrHandleAppLaunch(
        appKey: string,
        rawIp: string,
        userAgent: string,
        playerEmail?: string,
        playerName?: string,
        targetRedirect?: string,
    ): Promise<{ type: 'redirect'; url: string } | { type: 'html'; html: string }> {
        const developer = await this.resolveDeveloperByAppKey(appKey);
        const latestEntry = developer.hackathonEntries?.[0];
        const projectName = latestEntry?.projectName || `${developer.studioName || developer.name || 'Developer'}'s App`;
        const destinationUrl =
            targetRedirect ||
            latestEntry?.apkUrl ||
            latestEntry?.videoUrl ||
            latestEntry?.githubUrl ||
            `https://mavuly.com/register?ref=${developer.referralCode || ''}`;

        if (!playerEmail || !this.isValidRealEmail(playerEmail, developer.email)) {
            const devName = developer.studioName || developer.name || 'the developer';
            const hiddenTarget = targetRedirect
                ? '<input type="hidden" name="target" value="' + targetRedirect + '" />'
                : '';

            const html = [
                '<!DOCTYPE html><html lang="en"><head>',
                '<meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />',
                '<title>Launch ' + projectName + ' - Mavuly Hackathon 2026</title>',
                '<style>',
                'body{margin:0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;background:#0b0f19;color:#f9fafb;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px;box-sizing:border-box}',
                '.card{background:#111827;border:1px solid #1f2937;border-radius:16px;max-width:420px;width:100%;padding:28px;box-shadow:0 20px 40px rgba(0,0,0,.5);text-align:center}',
                '.badge{display:inline-block;background:rgba(16,185,129,.15);color:#10b981;font-size:12px;font-weight:700;padding:6px 12px;border-radius:999px;margin-bottom:14px}',
                'h1{font-size:22px;margin:0 0 8px;color:#fff}p{font-size:14px;color:#9ca3af;line-height:1.5;margin:0 0 20px}',
                'input{width:100%;padding:13px 14px;margin-bottom:12px;border-radius:10px;border:1px solid #374151;background:#1f2937;color:#fff;font-size:15px;box-sizing:border-box;outline:none}',
                'button{width:100%;padding:14px;border:none;border-radius:10px;background:#10b981;color:#fff;font-size:16px;font-weight:700;cursor:pointer}',
                '.bonus{margin-top:14px;font-size:12px;color:#6ee7b7}',
                '</style></head><body><div class="card">',
                '<div class="badge">MAVULY HACKATHON 2026</div>',
                '<h1>' + projectName + '</h1>',
                '<p>Enter your email to launch or download this app and support <strong>' + devName + '</strong> in the Mavuly Hackathon!</p>',
                '<form method="GET" action="/api/v1/hackathon/launch/' + encodeURIComponent(appKey) + '">',
                hiddenTarget,
                '<input type="text" name="name" placeholder="Your Name (optional)" />',
                '<input type="email" name="email" placeholder="Enter your email address" required />',
                '<button type="submit">Continue to App / Download</button>',
                '</form><div class="bonus">We will also send you +50 Free KudiCoins to play on Mavuly!</div>',
                '</div></body></html>',
            ].join('');

            return { type: 'html', html };
        }

        await this.saveDeveloperLeadAndSendInvite(developer, playerEmail, playerName || null, 'LAUNCH_LINK', true);

        const ipHash = crypto.createHash('sha256').update(rawIp || 'unknown').digest('hex').slice(0, 32);
        const deviceFingerprint = crypto
            .createHash('sha256')
            .update(`${playerEmail.trim().toLowerCase()}-${rawIp || 'ip'}`)
            .digest('hex')
            .slice(0, 32);

        let isFlaggedBot = false;
        let flagReason: string | null = null;

        if (!userAgent || BOT_USER_AGENT_REGEX.test(userAgent)) {
            isFlaggedBot = true;
            flagReason = 'AUTOMATED_SCRIPT_USER_AGENT';
        }

        if (!isFlaggedBot) {
            const existingIpSessions = await this.prisma.hackathonAppSession.findMany({
                where: {
                    developerId: developer.id,
                    ipHash,
                    isFlaggedBot: false,
                },
                select: { deviceId: true },
            });

            const distinctDevicesOnIp = new Set(existingIpSessions.map(s => s.deviceId));
            if (!distinctDevicesOnIp.has(deviceFingerprint) && distinctDevicesOnIp.size >= 3) {
                isFlaggedBot = true;
                flagReason = 'IP_DEVICE_CAP_EXCEEDED';
            }
        }

        await this.prisma.hackathonAppSession.create({
            data: {
                developerId: developer.id,
                deviceId: deviceFingerprint,
                ipHash,
                userAgent: (userAgent || '').slice(0, 255),
                isVerified: !isFlaggedBot,
                isFlaggedBot,
                flagReason,
            },
        });

        return { type: 'redirect', url: destinationUrl };
    }

    async syncDeveloperUserEmails(
        appKey: string,
        payload: { emails?: string[]; users?: { email: string; name?: string }[] },
    ) {
        const developer = await this.resolveDeveloperByAppKey(appKey);

        const rawList: { email: string; name?: string }[] = [];
        if (Array.isArray(payload.emails)) {
            for (const e of payload.emails) {
                if (typeof e === 'string') rawList.push({ email: e });
            }
        }
        if (Array.isArray(payload.users)) {
            for (const u of payload.users) {
                if (u && typeof u.email === 'string') rawList.push({ email: u.email, name: u.name });
            }
        }

        if (rawList.length === 0) {
            throw new BadRequestException('Please provide an array of emails or users to sync.');
        }

        let addedCount = 0;
        let skippedOrDuplicateCount = 0;

        for (const item of rawList.slice(0, 500)) {
            const added = await this.saveDeveloperLeadAndSendInvite(
                developer,
                item.email,
                item.name || null,
                'SDK_SYNC',
                true,
            );
            if (added) {
                addedCount++;
            } else {
                skippedOrDuplicateCount++;
            }
        }

        const totalVerifiedEmails = await this.prisma.hackathonDeveloperLead.count({
            where: { developerId: developer.id },
        });

        return {
            success: true,
            message: `Synced ${addedCount} new verified user emails.`,
            addedCount,
            skippedOrDuplicateCount,
            totalVerifiedEmails,
        };
    }

    async getAdminDeveloperLeads(page: number = 1, limit: number = 50, developerId?: string) {
        const safePage = Math.max(1, Number(page) || 1);
        const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
        const skip = (safePage - 1) * safeLimit;
        const whereClause = developerId ? { developerId } : {};

        const [leads, total] = await Promise.all([
            this.prisma.hackathonDeveloperLead.findMany({
                where: whereClause,
                skip,
                take: safeLimit,
                orderBy: { createdAt: 'desc' },
                include: {
                    developer: {
                        select: {
                            id: true,
                            name: true,
                            studioName: true,
                            email: true,
                            referralCode: true,
                            hackathonEntries: {
                                select: { projectName: true, teamName: true },
                                take: 1,
                            },
                        },
                    },
                },
            }),
            this.prisma.hackathonDeveloperLead.count({ where: whereClause }),
        ]);

        const emails = leads.map(l => l.email);
        const existingMavulyUsers = emails.length
            ? await this.prisma.user.findMany({
                where: { email: { in: emails } },
                select: { email: true },
            })
            : [];
        const registeredSet = new Set(existingMavulyUsers.map(u => u.email.toLowerCase()));

        const data = leads.map(lead => ({
            id: lead.id,
            email: lead.email,
            name: lead.name,
            source: lead.source,
            inviteSent: lead.inviteSent,
            inviteSentAt: lead.inviteSentAt,
            joinedMavuly: registeredSet.has(lead.email.toLowerCase()),
            createdAt: lead.createdAt,
            developer: {
                id: lead.developer?.id ?? null,
                name: lead.developer?.studioName || lead.developer?.name || null,
                email: lead.developer?.email ?? null,
                referralCode: lead.developer?.referralCode ?? null,
                projectName: lead.developer?.hackathonEntries?.[0]?.projectName ?? null,
            },
        }));

        return {
            data,
            meta: {
                total,
                page: safePage,
                totalPages: Math.max(1, Math.ceil(total / safeLimit)),
            },
        };
    }

    async broadcastInviteToDeveloperLeads(onlyUnsent: boolean = true) {
        const whereClause = onlyUnsent ? { inviteSent: false } : {};
        const leads = await this.prisma.hackathonDeveloperLead.findMany({
            where: whereClause,
            include: {
                developer: {
                    select: {
                        name: true,
                        studioName: true,
                        referralCode: true,
                        hackathonEntries: {
                            select: { projectName: true },
                            take: 1,
                        },
                    },
                },
            },
        });

        let emailsSent = 0;
        let failed = 0;

        for (const lead of leads) {
            const projectName = lead.developer?.hackathonEntries?.[0]?.projectName || 'a Mavuly Hackathon Game';
            const devName = lead.developer?.studioName || lead.developer?.name || 'a Mavuly Developer';
            try {
                await this.mailService.sendPlayerMavulyInviteEmail(
                    lead.email,
                    lead.name,
                    projectName,
                    devName,
                    lead.developer?.referralCode || null,
                );
                await this.prisma.hackathonDeveloperLead.update({
                    where: { id: lead.id },
                    data: { inviteSent: true, inviteSentAt: new Date() },
                });
                emailsSent++;
            } catch (err) {
                console.error(`Failed to send invite to lead ${lead.email}:`, err);
                failed++;
            }
        }

        return {
            success: true,
            message: 'Player Mavuly invite broadcast completed.',
            totalProcessed: leads.length,
            emailsSent,
            failed,
        };
    }

    async startSdkSession(
        appKey: string,
        deviceId: string,
        rawIp: string,
        userAgent: string,
        playerEmail?: string,
        playerName?: string,
    ) {
        if (!deviceId || deviceId.trim().length < 6) {
            throw new BadRequestException('A valid deviceId is required.');
        }

        const developer = await this.resolveDeveloperByAppKey(appKey);

        if (playerEmail) {
            await this.saveDeveloperLeadAndSendInvite(
                developer,
                playerEmail,
                playerName || null,
                'SDK_SESSION',
                true,
            );
        }

        const cleanDeviceId = deviceId.trim().slice(0, 128);
        const ipHash = crypto.createHash('sha256').update(rawIp || 'unknown').digest('hex').slice(0, 32);

        let isFlaggedBot = false;
        let flagReason: string | null = null;

        if (!userAgent || BOT_USER_AGENT_REGEX.test(userAgent)) {
            isFlaggedBot = true;
            flagReason = 'AUTOMATED_SCRIPT_USER_AGENT';
        }

        if (!isFlaggedBot) {
            const existingIpSessions = await this.prisma.hackathonAppSession.findMany({
                where: {
                    developerId: developer.id,
                    ipHash,
                    isFlaggedBot: false,
                },
                select: { deviceId: true },
            });

            const distinctDevicesOnIp = new Set(existingIpSessions.map(s => s.deviceId));
            if (!distinctDevicesOnIp.has(cleanDeviceId) && distinctDevicesOnIp.size >= 3) {
                isFlaggedBot = true;
                flagReason = 'IP_DEVICE_CAP_EXCEEDED';
            }
        }

        if (isFlaggedBot) {
            await this.prisma.user.update({
                where: { id: developer.id },
                data: { tamperAttemptCount: { increment: 1 } },
            });
        }

        const session = await this.prisma.hackathonAppSession.create({
            data: {
                developerId: developer.id,
                deviceId: cleanDeviceId,
                ipHash,
                userAgent: (userAgent || '').slice(0, 255),
                isVerified: false,
                isFlaggedBot,
                flagReason,
            },
        });

        return {
            sessionId: session.id,
            status: 'ok',
        };
    }

    async recordSdkHeartbeat(sessionId: string) {
        if (!sessionId) throw new BadRequestException('sessionId is required');

        const session = await this.prisma.hackathonAppSession.findUnique({
            where: { id: sessionId },
        });

        if (!session) throw new NotFoundException('Session not found');

        const elapsedSeconds = Math.floor((Date.now() - new Date(session.startedAt).getTime()) / 1000);
        const shouldVerify = session.isVerified || (!session.isFlaggedBot && elapsedSeconds >= 55);

        await this.prisma.hackathonAppSession.update({
            where: { id: session.id },
            data: {
                isVerified: shouldVerify,
                heartbeatCount: { increment: 1 },
                lastSeenAt: new Date(),
            },
        });

        return {
            sessionId: session.id,
            status: 'ok',
        };
    }

    async joinHackathon(userId: string) {
        const existing = await this.prisma.hackathonParticipant.findUnique({
            where: { userId },
        });

        if (existing) {
            throw new BadRequestException('You have already joined the hackathon.');
        }

        const registrationDeadline = new Date('2026-11-27T23:59:59+01:00');
        if (new Date() > registrationDeadline) {
            throw new BadRequestException('Hackathon registration closed on November 27, 2026 (11:59 PM WAT).');
        }

        const sdkAppKey = await this.ensureDeveloperApiKey(userId);

        const participant = await this.prisma.hackathonParticipant.create({
            data: { userId },
            include: { user: true },
        });

        const whatsappLink = `https://api.mavuly.com/api/v1/hackathon/whatsapp`;
        const code = participant.user.referralCode;

        try {
            await this.mailService.sendHackathonWelcomeEmail(
                participant.user.email,
                participant.user.name || 'Participant',
                whatsappLink,
            );
        } catch (error) {
            console.error('Failed to send hackathon welcome email:', error);
        }

        return {
            success: true,
            message: 'Successfully joined the hackathon',
            whatsappLink,
            sdkAppKey,
            appLaunchLink: code ? `https://api.mavuly.com/api/v1/hackathon/launch/${code}` : null,
            referralCode: code,
            referralLink: code ? `https://mavuly.com/register?ref=${code}` : null,
        };
    }

    async broadcastOnboardingEmailToAllParticipants() {
        const participants = await this.prisma.hackathonParticipant.findMany({
            include: {
                user: {
                    select: { email: true, name: true },
                },
            },
        });

        let emailsSent = 0;
        let failed = 0;

        for (const item of participants) {
            if (!item.user?.email) continue;
            try {
                await this.mailService.sendHackathonOnboardingEmail(item.user.email);
                emailsSent++;
            } catch (error) {
                console.error(`Failed to send onboarding email to ${item.user.email}:`, error);
                failed++;
            }
        }

        return {
            success: true,
            message: 'Hackathon submission guide broadcast completed.',
            totalParticipants: participants.length,
            emailsSent,
            failed,
        };
    }

    async getMyEntryStatus(userId: string) {
        const sdkAppKey = await this.ensureDeveloperApiKey(userId);

        const [participant, entry, user, telemetry] = await Promise.all([
            this.prisma.hackathonParticipant.findUnique({ where: { userId } }),
            this.prisma.hackathonEntry.findFirst({ where: { userId } }),
            this.prisma.user.findUnique({
                where: { id: userId },
                select: {
                    referralCode: true,
                    referrals: { select: { isEmailVerified: true } },
                },
            }),
            this.getDeveloperTelemetryCounts(userId),
        ]);

        const totalReferrals = user?.referrals.length || 0;
        const verifiedReferrals = user?.referrals.filter(r => r.isEmailVerified).length || 0;
        const code = user?.referralCode || null;

        return {
            joined: !!participant,
            entry,
            isHackathonWinner: Boolean(entry?.isWinner),
            winnerRank: entry?.winnerRank ?? null,
            sdkAppKey,
            appLaunchLink: code ? `https://api.mavuly.com/api/v1/hackathon/launch/${code}` : null,
            referralCode: code,
            referralLink: code ? `https://mavuly.com/register?ref=${code}` : null,
            totalReferrals,
            verifiedReferrals,
            uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
            verifiedPlayerEmailsCount: telemetry.verifiedPlayerEmailsCount,
            verifiedSessions: telemetry.verifiedSessions,
            verifiedAppSessions: telemetry.verifiedAppSessions,
            appTelemetry: {
                uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
                verifiedPlayerEmailsCount: telemetry.verifiedPlayerEmailsCount,
                verifiedSessions: telemetry.verifiedSessions,
                verifiedAppSessions: telemetry.verifiedAppSessions,
            },
        };
    }

    async getAdminParticipants(page: number = 1, limit: number = 20) {
        const safePage = Math.max(1, Number(page) || 1);
        const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
        const skip = (safePage - 1) * safeLimit;

        const [items, total] = await Promise.all([
            this.prisma.hackathonParticipant.findMany({
                skip,
                take: safeLimit,
                orderBy: { joinedAt: 'desc' },
                include: {
                    user: {
                        select: {
                            id: true,
                            name: true,
                            email: true,
                            phone: true,
                            apiKey: true,
                            referralCode: true,
                            referrals: { select: { isEmailVerified: true } },
                            hackathonEntries: {
                                orderBy: { createdAt: 'desc' },
                                take: 1,
                            },
                        },
                    },
                },
            }),
            this.prisma.hackathonParticipant.count(),
        ]);

        const data = await Promise.all(
            items.map(async item => {
                const referrals = item.user?.referrals || [];
                const code = item.user?.referralCode ?? null;
                const latestEntry = item.user?.hackathonEntries?.[0] || null;
                const telemetry = item.user?.id
                    ? await this.getDeveloperTelemetryCounts(item.user.id)
                    : {
                        uniqueVerifiedAppUsers: 0,
                        verifiedDeviceUsers: 0,
                        verifiedPlayerEmailsCount: 0,
                        verifiedSessions: 0,
                        verifiedAppSessions: 0,
                        flaggedBotAttempts: 0,
                    };

                return {
                    name: item.user?.name ?? null,
                    email: item.user?.email ?? null,
                    phone: item.user?.phone ?? null,
                    joinedAt: item.joinedAt,
                    sdkAppKey: item.user?.apiKey ?? code,
                    appLaunchLink: code ? `https://api.mavuly.com/api/v1/hackathon/launch/${code}` : null,
                    referralCode: code,
                    referralLink: code ? `https://mavuly.com/register?ref=${code}` : null,
                    totalReferrals: referrals.length,
                    verifiedReferrals: referrals.filter(r => r.isEmailVerified).length,
                    uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
                    verifiedPlayerEmailsCount: telemetry.verifiedPlayerEmailsCount,
                    verifiedSessions: telemetry.verifiedSessions,
                    verifiedAppSessions: telemetry.verifiedAppSessions,
                    flaggedBotAttempts: telemetry.flaggedBotAttempts,
                    appTelemetry: telemetry,
                    hasSubmitted: !!latestEntry,
                    isWinner: Boolean(latestEntry?.isWinner),
                    winnerRank: latestEntry?.winnerRank ?? null,
                    submission: latestEntry,
                };
            }),
        );

        return {
            data,
            meta: {
                total,
                page: safePage,
                totalPages: Math.max(1, Math.ceil(total / safeLimit)),
            },
        };
    }

    async getAdminSubmissions(page: number = 1, limit: number = 20) {
        const safePage = Math.max(1, Number(page) || 1);
        const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
        const skip = (safePage - 1) * safeLimit;

        const [entries, total] = await Promise.all([
            this.prisma.hackathonEntry.findMany({
                skip,
                take: safeLimit,
                orderBy: { createdAt: 'desc' },
                include: {
                    user: {
                        select: {
                            id: true,
                            name: true,
                            email: true,
                            phone: true,
                            apiKey: true,
                            referralCode: true,
                            referrals: { select: { isEmailVerified: true } },
                        },
                    },
                },
            }),
            this.prisma.hackathonEntry.count(),
        ]);

        const data = await Promise.all(
            entries.map(async entry => {
                const referrals = entry.user?.referrals || [];
                const telemetry = entry.user?.id
                    ? await this.getDeveloperTelemetryCounts(entry.user.id)
                    : {
                        uniqueVerifiedAppUsers: 0,
                        verifiedDeviceUsers: 0,
                        verifiedPlayerEmailsCount: 0,
                        verifiedSessions: 0,
                        verifiedAppSessions: 0,
                        flaggedBotAttempts: 0,
                    };

                return {
                    id: entry.id,
                    teamName: entry.teamName,
                    projectName: entry.projectName,
                    description: entry.description,
                    videoUrl: entry.videoUrl,
                    pitchDeckUrl: entry.pitchDeckUrl,
                    apkUrl: entry.apkUrl,
                    githubUrl: entry.githubUrl,
                    isWinner: entry.isWinner,
                    winnerRank: entry.winnerRank,
                    prizeAmountNgn: entry.prizeAmountNgn ? Number(entry.prizeAmountNgn) : null,
                    prizeStatus: entry.prizeStatus,
                    featuredOnDonnela: entry.featuredOnDonnela,
                    submittedAt: entry.createdAt,
                    uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
                    verifiedPlayerEmailsCount: telemetry.verifiedPlayerEmailsCount,
                    verifiedSessions: telemetry.verifiedSessions,
                    verifiedAppSessions: telemetry.verifiedAppSessions,
                    flaggedBotAttempts: telemetry.flaggedBotAttempts,
                    appTelemetry: telemetry,
                    developer: {
                        id: entry.user?.id ?? null,
                        name: entry.user?.name ?? null,
                        email: entry.user?.email ?? null,
                        phone: entry.user?.phone ?? null,
                        sdkAppKey: entry.user?.apiKey ?? entry.user?.referralCode ?? null,
                        referralCode: entry.user?.referralCode ?? null,
                        totalReferrals: referrals.length,
                        verifiedReferrals: referrals.filter(r => r.isEmailVerified).length,
                        uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
                        verifiedPlayerEmailsCount: telemetry.verifiedPlayerEmailsCount,
                        verifiedSessions: telemetry.verifiedSessions,
                        verifiedAppSessions: telemetry.verifiedAppSessions,
                        flaggedBotAttempts: telemetry.flaggedBotAttempts,
                    },
                };
            }),
        );

        return {
            data,
            meta: {
                total,
                page: safePage,
                totalPages: Math.max(1, Math.ceil(total / safeLimit)),
            },
        };
    }

    async generateUploadPolicy(userId: string, contentType: string, requestedExtension?: string) {
        const participant = await this.prisma.hackathonParticipant.findUnique({ where: { userId } });
        if (!participant) {
            throw new BadRequestException('You must join the hackathon first.');
        }

        let safeExt = ALLOWED_UPLOADS[contentType];
        if (contentType === 'application/octet-stream' && requestedExtension) {
            const cleanReqExt = requestedExtension.replace('.', '').toLowerCase();
            if (['apk', 'zip', 'mp4', 'webm', 'mov', 'pdf', 'doc', 'docx', 'ppt', 'pptx', 'png', 'jpg', 'jpeg', 'webp'].includes(cleanReqExt)) {
                safeExt = cleanReqExt;
            }
        }

        if (!safeExt) {
            throw new BadRequestException('Only PDF, DOC, DOCX, PPT, PPTX, MP4, WebM, MOV, APK, ZIP, and image formats are allowed.');
        }

        const bucketName = this.configService.get<string>('MINIO_BUCKET_NAME')!;
        let endpoint = this.configService.get<string>('MINIO_ENDPOINT')!;
        if (endpoint.endsWith('/')) endpoint = endpoint.slice(0, -1);

        const fileKey = `hackathon-demos/${userId}/${uuidv4()}.${safeExt}`;

        const { url, fields } = await createPresignedPost(this.s3Client, {
            Bucket: bucketName,
            Key: fileKey,
            Conditions: [
                ['content-length-range', 1, 524288000],
            ],
            Fields: {
                'Content-Type': contentType,
            },
            Expires: 3600,
        });

        const finalUrl = `${endpoint}/${bucketName}/${fileKey}`;
        return {
            uploadUrl: url,
            fields,
            finalVideoUrl: finalUrl,
            finalFileUrl: finalUrl,
            finalUrl,
        };
    }

    private validateEntryUrls(
        userId: string,
        data: { videoUrl?: string; pitchDeckUrl?: string; apkUrl?: string; githubUrl?: string },
    ) {
        if (data.githubUrl && !data.githubUrl.startsWith('https://github.com/')) {
            throw new BadRequestException('GitHub URL must be a valid https://github.com/ link.');
        }

        if (data.videoUrl) {
            if (data.videoUrl.length > 500 || !data.videoUrl.startsWith('https://')) {
                throw new BadRequestException('Demo video URL must be a valid https:// link (max 500 chars).');
            }
        }

        if (data.pitchDeckUrl) {
            if (data.pitchDeckUrl.length > 500 || !data.pitchDeckUrl.startsWith('https://')) {
                throw new BadRequestException('Pitch deck URL must be a valid https:// link (max 500 chars).');
            }
        }

        if (data.apkUrl) {
            if (data.apkUrl.length > 500 || !data.apkUrl.startsWith('https://')) {
                throw new BadRequestException('APK / App URL must be a valid https:// link (max 500 chars).');
            }
        }
    }

    async registerEntry(
        userId: string,
        data: {
            teamName: string;
            projectName: string;
            description: string;
            videoUrl?: string;
            pitchDeckUrl?: string;
            apkUrl?: string;
            githubUrl?: string;
        },
    ) {
        const participant = await this.prisma.hackathonParticipant.findUnique({
            where: { userId },
            include: { user: true },
        });
        if (!participant) throw new BadRequestException('You must join the hackathon first.');

        const existingEntry = await this.prisma.hackathonEntry.findFirst({ where: { userId } });
        if (existingEntry) throw new ConflictException('You have already submitted a hackathon project. Use PATCH /hackathon/my-entry to update it.');

        const submissionDeadline = new Date('2026-12-06T23:59:59+01:00');
        if (new Date() > submissionDeadline) {
            throw new BadRequestException('The hackathon submission deadline has passed (Dec 6, 2026 at 11:59 PM WAT).');
        }

        if (!data.teamName || data.teamName.length < 2 || data.teamName.length > 60) {
            throw new BadRequestException('Team name must be 2-60 characters.');
        }
        if (!data.projectName || data.projectName.length < 2 || data.projectName.length > 80) {
            throw new BadRequestException('Project name must be 2-80 characters.');
        }
        if (!data.description || data.description.length < 20 || data.description.length > 2000) {
            throw new BadRequestException('Description must be 20-2000 characters.');
        }

        if (!data.videoUrl && !data.pitchDeckUrl && !data.apkUrl) {
            throw new BadRequestException('Please provide a demo video, pitch deck, or APK.');
        }

        this.validateEntryUrls(userId, data);

        const entry = await this.prisma.hackathonEntry.create({
            data: {
                userId,
                teamName: data.teamName,
                projectName: data.projectName,
                description: data.description,
                videoUrl: data.videoUrl || null,
                pitchDeckUrl: data.pitchDeckUrl || null,
                apkUrl: data.apkUrl || null,
                githubUrl: data.githubUrl,
            },
        });

        try {
            await this.mailService.sendHackathonSubmissionEmail(
                participant.user.email,
                participant.user.name || 'Participant',
                data.projectName,
            );
        } catch (error) {
            console.error('Failed to send hackathon submission email:', error);
        }

        return entry;
    }

    async updateEntry(
        userId: string,
        data: {
            teamName?: string;
            projectName?: string;
            description?: string;
            videoUrl?: string;
            pitchDeckUrl?: string;
            apkUrl?: string;
            githubUrl?: string;
        },
    ) {
        const existingEntry = await this.prisma.hackathonEntry.findFirst({ where: { userId } });
        if (!existingEntry) {
            throw new NotFoundException('No existing submission found. Use POST /hackathon/register first.');
        }

        const submissionDeadline = new Date('2026-12-06T23:59:59+01:00');
        if (new Date() > submissionDeadline) {
            throw new BadRequestException('The hackathon submission deadline has passed (Dec 6, 2026 at 11:59 PM WAT).');
        }

        if (data.teamName !== undefined && (data.teamName.length < 2 || data.teamName.length > 60)) {
            throw new BadRequestException('Team name must be 2-60 characters.');
        }
        if (data.projectName !== undefined && (data.projectName.length < 2 || data.projectName.length > 80)) {
            throw new BadRequestException('Project name must be 2-80 characters.');
        }
        if (data.description !== undefined && (data.description.length < 20 || data.description.length > 2000)) {
            throw new BadRequestException('Description must be 20-2000 characters.');
        }

        this.validateEntryUrls(userId, data);

        return this.prisma.hackathonEntry.update({
            where: { id: existingEntry.id },
            data: {
                teamName: data.teamName ?? existingEntry.teamName,
                projectName: data.projectName ?? existingEntry.projectName,
                description: data.description ?? existingEntry.description,
                videoUrl: data.videoUrl !== undefined ? data.videoUrl : existingEntry.videoUrl,
                pitchDeckUrl: data.pitchDeckUrl !== undefined ? data.pitchDeckUrl : existingEntry.pitchDeckUrl,
                apkUrl: data.apkUrl !== undefined ? data.apkUrl : existingEntry.apkUrl,
                githubUrl: data.githubUrl !== undefined ? data.githubUrl : existingEntry.githubUrl,
            },
        });
    }
}
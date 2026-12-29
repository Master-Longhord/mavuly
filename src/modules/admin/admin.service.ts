import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TransactionType } from '@prisma/client';

@Injectable()
export class AdminService {
    constructor(private prisma: PrismaService) { }

    async getDashboardStats() {
        const totalUsers = await this.prisma.user.count();
        const activeTesters = await this.prisma.user.count({ where: { accountType: 'TESTER', isActive: true } });
        const activeCampaigns = await this.prisma.campaign.count({ where: { status: 'ACTIVE' } });
        const pendingKyc = await this.prisma.user.count({ where: { kycStatus: 'PENDING' } });
        const pendingApps = await this.prisma.developerApp.count({ where: { moderationStatus: 'PENDING' } });
        const openDisputes = await this.prisma.ticket.count({ where: { status: 'OPEN' } });

        const payoutsAgg = await this.prisma.transaction.aggregate({
            where: { type: TransactionType.WITHDRAWAL, status: 'COMPLETED' },
            _sum: { amount: true },
        });
        const totalPayouts = Number(payoutsAgg._sum?.amount || 0);

        const revenueAgg = await this.prisma.transaction.aggregate({
            where: { type: TransactionType.PLATFORM_PROFIT, status: 'COMPLETED' },
            _sum: { amount: true },
        });
        const platformRevenue = Number(revenueAgg._sum?.amount || 0);

        return {
            totalUsers,
            activeTesters,
            activeCampaigns,
            totalPayouts,
            pendingKyc,
            pendingApps,
            openDisputes,
            platformRevenue,
        };
    }

    async getAllUsers() {
        return this.prisma.user.findMany({
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                name: true,
                studioName: true,
                email: true,
                phone: true,
                accountType: true,
                country: true,
                kycStatus: true,
                developerVerified: true,
                coinBalance: true,
                escrowBalance: true,
                referralCode: true,
                referredBy: { select: { id: true, name: true, referralCode: true } },
                _count: { select: { referrals: true, apps: true } },
                isActive: true,
                createdAt: true,
            },
        });
    }

    async approveDeveloperAccount(userId: string, approved: boolean = true) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user) throw new NotFoundException('Developer account not found');

        const updated = await this.prisma.user.update({
            where: { id: userId },
            data: {
                developerVerified: approved,
                kycStatus: approved ? 'VERIFIED' : 'PENDING',
            },
            select: {
                id: true,
                name: true,
                studioName: true,
                email: true,
                developerVerified: true,
                kycStatus: true,
            },
        });

        await this.prisma.notification.create({
            data: {
                userId,
                message: approved
                    ? '✅ Your Mavuly Developer account has been approved! You can now submit apps for monetization.'
                    : '⚠️ Your Mavuly Developer account verification has been set back to pending review.',
            },
        });

        return {
            message: approved ? 'Developer account approved!' : 'Developer account set to pending.',
            developer: updated,
        };
    }

    async getAllDeveloperApps(status?: string) {
        const whereClause = status ? { moderationStatus: status.toUpperCase() } : {};

        const apps = await this.prisma.developerApp.findMany({
            where: whereClause,
            orderBy: { createdAt: 'desc' },
            include: {
                developer: {
                    select: {
                        id: true,
                        name: true,
                        studioName: true,
                        email: true,
                        phone: true,
                        developerVerified: true,
                        apiKey: true,
                    },
                },
            },
        });

        return apps.map(app => ({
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
            adProvider: app.adProvider,
            adsterraDirectLink: app.adsterraDirectLink,
            adsterraScriptUrl: app.adsterraScriptUrl,
            bannerAdUnitId: app.bannerAdUnitId,
            interstitialAdUnitId: app.interstitialAdUnitId,
            rewardedAdUnitId: app.rewardedAdUnitId,
            revenueSharePercent: Number(app.revenueSharePercent),
            grossRevenueUsd: Number(app.grossRevenueUsd),
            platformFeeUsd: Number(app.platformFeeUsd),
            developerNetUsd: Number(app.developerNetUsd),
            createdAt: app.createdAt,
            developer: app.developer,
        }));
    }

    async reviewAndConfigureDeveloperApp(
        appId: string,
        dto: {
            moderationStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
            moderationNotes?: string;
            hostingStatus?: 'PENDING_REVIEW' | 'HOSTED_ON_MAVULY' | 'LIVE_ON_STORES';
            playStoreUrl?: string;
            appStoreUrl?: string;
            playUrl?: string;
            adProvider?: string;
            adsterraDirectLink?: string;
            adsterraScriptUrl?: string;
            bannerAdUnitId?: string;
            interstitialAdUnitId?: string;
            rewardedAdUnitId?: string;
            revenueSharePercent?: number;
        },
    ) {
        const app = await this.prisma.developerApp.findUnique({
            where: { id: appId },
            include: { developer: true },
        });
        if (!app) throw new NotFoundException('Developer app not found');

        if (dto.moderationStatus && !['PENDING', 'APPROVED', 'REJECTED'].includes(dto.moderationStatus)) {
            throw new BadRequestException('moderationStatus must be PENDING, APPROVED, or REJECTED');
        }

        const nextStatus = dto.moderationStatus || app.moderationStatus;

        const updatedApp = await this.prisma.developerApp.update({
            where: { id: appId },
            data: {
                moderationStatus: nextStatus,
                moderationNotes: dto.moderationNotes !== undefined ? dto.moderationNotes : app.moderationNotes,
                hostingStatus: dto.hostingStatus ?? app.hostingStatus,
                playStoreUrl: dto.playStoreUrl !== undefined ? dto.playStoreUrl : app.playStoreUrl,
                appStoreUrl: dto.appStoreUrl !== undefined ? dto.appStoreUrl : app.appStoreUrl,
                playUrl: dto.playUrl !== undefined ? dto.playUrl : app.playUrl,
                adProvider: dto.adProvider ?? app.adProvider,
                adsterraDirectLink: dto.adsterraDirectLink !== undefined ? dto.adsterraDirectLink : app.adsterraDirectLink,
                adsterraScriptUrl: dto.adsterraScriptUrl !== undefined ? dto.adsterraScriptUrl : app.adsterraScriptUrl,
                bannerAdUnitId: dto.bannerAdUnitId !== undefined ? dto.bannerAdUnitId : app.bannerAdUnitId,
                interstitialAdUnitId: dto.interstitialAdUnitId !== undefined ? dto.interstitialAdUnitId : app.interstitialAdUnitId,
                rewardedAdUnitId: dto.rewardedAdUnitId !== undefined ? dto.rewardedAdUnitId : app.rewardedAdUnitId,
                revenueSharePercent: dto.revenueSharePercent !== undefined ? dto.revenueSharePercent : app.revenueSharePercent,
            },
        });

        if (nextStatus === 'APPROVED') {
            await this.prisma.notification.create({
                data: {
                    userId: app.developerId,
                    message: `🎉 Your app "${app.name}" has been APPROVED! Status: ${updatedApp.hostingStatus}.`,
                },
            });
        } else if (nextStatus === 'REJECTED') {
            await this.prisma.notification.create({
                data: {
                    userId: app.developerId,
                    message: `⚠️ Your app "${app.name}" requires updates before approval. Note: ${dto.moderationNotes || 'Please check moderation notes.'}`,
                },
            });
        }

        return {
            message: `App "${updatedApp.name}" updated (${updatedApp.moderationStatus} / ${updatedApp.hostingStatus})!`,
            app: updatedApp,
        };
    }

    async getReferralLeaderboard() {
        const usersWithReferrals = await this.prisma.user.findMany({
            where: {
                referrals: { some: {} },
            },
            select: {
                id: true,
                name: true,
                studioName: true,
                email: true,
                accountType: true,
                referralCode: true,
                referrals: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                        phone: true,
                        isEmailVerified: true,
                        createdAt: true,
                    },
                },
            },
        });

        return usersWithReferrals
            .map(u => {
                const verifiedReferrals = u.referrals.filter(r => r.isEmailVerified && Boolean(r.phone)).length;
                return {
                    id: u.id,
                    name: u.studioName || u.name,
                    email: u.email,
                    accountType: u.accountType,
                    referralCode: u.referralCode,
                    referralLink: u.referralCode ? `https://mavuly.com/register?ref=${u.referralCode}` : null,
                    totalReferrals: u.referrals.length,
                    verifiedReferrals,
                    coinsEarned: verifiedReferrals * 50,
                    referredUsers: u.referrals,
                };
            })
            .sort((a, b) => b.verifiedReferrals - a.verifiedReferrals);
    }

    async getAllCampaigns() {
        return this.prisma.campaign.findMany({
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                title: true,
                appName: true,
                developer: { select: { name: true, studioName: true } },
                status: true,
                targetTesters: true,
                completedTesters: true,
                rewardPerTask: true,
                createdAt: true,
            },
        });
    }

    async getAllPayouts() {
        const payouts = await this.prisma.transaction.findMany({
            where: { type: TransactionType.WITHDRAWAL },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                amount: true,
                status: true,
                createdAt: true,
                user: { select: { name: true, email: true } },
            },
        });

        return payouts.map(p => ({
            id: p.id,
            testerName: p.user?.name || 'Unknown',
            email: p.user?.email || 'Unknown',
            amount: p.amount,
            method: 'Flutterwave Bank Transfer',
            status: p.status,
            createdDate: p.createdAt,
        }));
    }

    async getAllDisputes() {
        const tickets = await this.prisma.ticket.findMany({
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                subject: true,
                status: true,
                category: true,
                createdAt: true,
                user: { select: { name: true, email: true } },
            },
        });

        return tickets.map(t => ({
            id: t.id,
            user: t.user?.name || t.user?.email || 'Unknown',
            subject: t.subject,
            status: t.status,
            priority: t.category === 'Payments' ? 'High' : 'Normal',
            createdDate: t.createdAt,
        }));
    }
}
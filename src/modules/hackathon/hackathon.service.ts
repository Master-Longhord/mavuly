import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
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
};

const BOT_USER_AGENT_REGEX = /(curl|postman|insomnia|python-requests|aiohttp|httpx|go-http-client|node-fetch|axios|scrapy|bot|spider|crawler|headless)/i;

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

    private async getDeveloperTelemetryCounts(developerId: string) {
        const sessions = await this.prisma.hackathonAppSession.findMany({
            where: { developerId },
            select: {
                deviceId: true,
                isVerified: true,
                isFlaggedBot: true,
            },
        });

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

        return {
            uniqueVerifiedAppUsers: verifiedDevices.size,
            verifiedSessions,
            verifiedAppSessions: verifiedSessions,
            flaggedBotAttempts,
        };
    }

    async trackZeroCodeAppLaunch(
        appKey: string,
        rawIp: string,
        userAgent: string,
        targetRedirect?: string,
    ): Promise<string> {
        const developer = await this.resolveDeveloperByAppKey(appKey);
        const ipHash = crypto.createHash('sha256').update(rawIp || 'unknown').digest('hex').slice(0, 32);
        const deviceFingerprint = crypto
            .createHash('sha256')
            .update(`${rawIp || 'ip'}-${userAgent || 'ua'}`)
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

        const latestEntry = developer.hackathonEntries?.[0];
        const destinationUrl =
            targetRedirect ||
            latestEntry?.apkUrl ||
            latestEntry?.videoUrl ||
            latestEntry?.githubUrl ||
            `https://mavuly.com/register?ref=${developer.referralCode || ''}`;

        return destinationUrl;
    }

    async startSdkSession(
        appKey: string,
        deviceId: string,
        rawIp: string,
        userAgent: string,
    ) {
        if (!deviceId || deviceId.trim().length < 6) {
            throw new BadRequestException('A valid deviceId is required.');
        }

        const developer = await this.resolveDeveloperByAppKey(appKey);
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
            message: 'Hackathon Sunday 7PM onboarding invite broadcast completed.',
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
            sdkAppKey,
            appLaunchLink: code ? `https://api.mavuly.com/api/v1/hackathon/launch/${code}` : null,
            referralCode: code,
            referralLink: code ? `https://mavuly.com/register?ref=${code}` : null,
            totalReferrals,
            verifiedReferrals,
            uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
            verifiedSessions: telemetry.verifiedSessions,
            verifiedAppSessions: telemetry.verifiedAppSessions,
            appTelemetry: {
                uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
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
                    : { uniqueVerifiedAppUsers: 0, verifiedSessions: 0, verifiedAppSessions: 0, flaggedBotAttempts: 0 };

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
                    verifiedSessions: telemetry.verifiedSessions,
                    verifiedAppSessions: telemetry.verifiedAppSessions,
                    flaggedBotAttempts: telemetry.flaggedBotAttempts,
                    appTelemetry: telemetry,
                    hasSubmitted: !!latestEntry,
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
                    : { uniqueVerifiedAppUsers: 0, verifiedSessions: 0, verifiedAppSessions: 0, flaggedBotAttempts: 0 };

                return {
                    id: entry.id,
                    teamName: entry.teamName,
                    projectName: entry.projectName,
                    description: entry.description,
                    videoUrl: entry.videoUrl,
                    pitchDeckUrl: entry.pitchDeckUrl,
                    apkUrl: entry.apkUrl,
                    githubUrl: entry.githubUrl,
                    submittedAt: entry.createdAt,
                    uniqueVerifiedAppUsers: telemetry.uniqueVerifiedAppUsers,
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
            if (['apk', 'zip', 'mp4', 'webm', 'mov', 'pdf', 'doc', 'docx', 'ppt', 'pptx'].includes(cleanReqExt)) {
                safeExt = cleanReqExt;
            }
        }

        if (!safeExt) {
            throw new BadRequestException('Only PDF, DOC, DOCX, PPT, PPTX, MP4, WebM, MOV, APK, and ZIP formats are allowed.');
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
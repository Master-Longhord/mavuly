import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { AdminService } from './admin.service';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '@prisma/client';

@Controller('admin')
@Roles(Role.ADMIN)
export class AdminController {
    constructor(private readonly adminService: AdminService) { }

    @Get('dashboard-stats')
    getDashboardStats() {
        return this.adminService.getDashboardStats();
    }

    @Get('users')
    getAllUsers() {
        return this.adminService.getAllUsers();
    }

    @Patch('developers/:userId/approve')
    approveDeveloperAccount(
        @Param('userId') userId: string,
        @Body() body: { approved?: boolean },
    ) {
        return this.adminService.approveDeveloperAccount(userId, body?.approved ?? true);
    }

    @Get('apps')
    getAllDeveloperApps(@Query('status') status?: string) {
        return this.adminService.getAllDeveloperApps(status);
    }

    @Patch('apps/:appId/review')
    reviewAndConfigureDeveloperApp(
        @Param('appId') appId: string,
        @Body()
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
        return this.adminService.reviewAndConfigureDeveloperApp(appId, dto);
    }

    @Get('referrals')
    getReferralLeaderboard() {
        return this.adminService.getReferralLeaderboard();
    }

    @Get('campaigns')
    getAllCampaigns() {
        return this.adminService.getAllCampaigns();
    }

    @Get('payouts')
    getAllPayouts() {
        return this.adminService.getAllPayouts();
    }

    @Get('disputes')
    getAllDisputes() {
        return this.adminService.getAllDisputes();
    }
}
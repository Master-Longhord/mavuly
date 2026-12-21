import { Controller, Post, Patch, Get, Body, Req, Res, Query, Param, Headers, UnauthorizedException, UseGuards, Redirect } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HackathonService } from './hackathon.service';
import { Public } from '../../common/decorators/public.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Throttle } from '@nestjs/throttler';

@UseGuards(JwtAuthGuard)
@Controller('hackathon')
export class HackathonController {
  constructor(
    private readonly hackathonService: HackathonService,
    private readonly configService: ConfigService,
  ) { }

  @Post('join')
  async joinHackathon(@Req() req: any) {
    return this.hackathonService.joinHackathon(req.user.id);
  }

  @Post('upload-url')
  async getUploadUrl(@Req() req: any, @Body() body: { contentType: string; extension?: string }) {
    return this.hackathonService.generateUploadPolicy(req.user.id, body.contentType, body.extension);
  }

  @Post('register')
  async register(
    @Req() req: any,
    @Body()
    body: {
      teamName: string;
      projectName: string;
      description: string;
      videoUrl?: string;
      pitchDeckUrl?: string;
      apkUrl?: string;
      githubUrl?: string;
    },
  ) {
    return this.hackathonService.registerEntry(req.user.id, body);
  }

  @Patch('my-entry')
  async updateMyEntry(
    @Req() req: any,
    @Body()
    body: {
      teamName?: string;
      projectName?: string;
      description?: string;
      videoUrl?: string;
      pitchDeckUrl?: string;
      apkUrl?: string;
      githubUrl?: string;
    },
  ) {
    return this.hackathonService.updateEntry(req.user.id, body);
  }

  @Patch('register')
  async updateRegisterAlias(
    @Req() req: any,
    @Body()
    body: {
      teamName?: string;
      projectName?: string;
      description?: string;
      videoUrl?: string;
      pitchDeckUrl?: string;
      apkUrl?: string;
      githubUrl?: string;
    },
  ) {
    return this.hackathonService.updateEntry(req.user.id, body);
  }

  @Get('my-entry')
  async getMyEntry(@Req() req: any) {
    return this.hackathonService.getMyEntryStatus(req.user.id);
  }

  @Get('winner/dashboard')
  async getWinnerDashboard(@Req() req: any) {
    return this.hackathonService.getWinnerDashboard(req.user.id);
  }

  @Post('winner/upload-url')
  async getWinnerUploadUrl(@Req() req: any, @Body() body: { contentType: string; extension?: string }) {
    return this.hackathonService.generateWinnerUploadPolicy(req.user.id, body.contentType, body.extension);
  }

  @Post('winner/apps')
  async publishWinnerApp(
    @Req() req: any,
    @Body()
    body: {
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
    return this.hackathonService.publishWinnerApp(req.user.id, body);
  }

  @Patch('winner/apps/:appId')
  async updateWinnerApp(
    @Req() req: any,
    @Param('appId') appId: string,
    @Body()
    body: {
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
    return this.hackathonService.updateWinnerApp(req.user.id, appId, body);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Patch('submissions/:entryId/winner')
  async setWinnerStatus(
    @Param('entryId') entryId: string,
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
    @Body()
    body?: {
      isWinner: boolean;
      winnerRank?: number;
      prizeAmountNgn?: number;
      prizeStatus?: 'PENDING' | 'PROCESSING' | 'PAID';
      featuredOnDonnela?: boolean;
      sendEmail?: boolean;
      dashboardUrl?: string;
    },
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.setHackathonWinnerStatus(entryId, {
      isWinner: Boolean(body?.isWinner),
      winnerRank: body?.winnerRank,
      prizeAmountNgn: body?.prizeAmountNgn,
      prizeStatus: body?.prizeStatus,
      featuredOnDonnela: body?.featuredOnDonnela,
      sendEmail: body?.sendEmail,
      dashboardUrl: body?.dashboardUrl,
    });
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('winners/announce-by-email')
  async announceWinnersByEmail(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
    @Body()
    body?: {
      dashboardUrl?: string;
      winners: {
        email: string;
        winnerRank?: number;
        prizeAmountNgn?: number;
        projectName?: string;
        featuredOnDonnela?: boolean;
      }[];
    },
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.announceWinnersByEmail(body?.winners || [], body?.dashboardUrl);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('winners/broadcast-email')
  async broadcastWinnerEmails(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
    @Body() body?: { dashboardUrl?: string },
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.broadcastEmailToAllWinners(body?.dashboardUrl);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Get('launch/:appKey')
  async launchDeveloperApp(
    @Req() req: any,
    @Res() res: any,
    @Param('appKey') appKey: string,
    @Query('email') email?: string,
    @Query('name') name?: string,
    @Query('target') target?: string,
  ) {
    const forwardedFor = req.headers['x-forwarded-for'];
    const rawIp = typeof forwardedFor === 'string' ? forwardedFor.split(',')[0]!.trim() : req.ip || '';
    const userAgent = req.headers['user-agent'] || '';

    const result = await this.hackathonService.renderOrHandleAppLaunch(
      appKey,
      rawIp,
      userAgent,
      email,
      name,
      target,
    );

    if (result.type === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(result.html);
    }

    return res.redirect(302, result.url);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Post('sdk/session-start')
  async sdkSessionStart(
    @Req() req: any,
    @Headers('x-app-key') headerAppKey?: string,
    @Body() body?: { appKey?: string; deviceId: string; email?: string; name?: string },
  ) {
    const appKey = headerAppKey || body?.appKey || '';
    const forwardedFor = req.headers['x-forwarded-for'];
    const rawIp = typeof forwardedFor === 'string' ? forwardedFor.split(',')[0]!.trim() : req.ip || '';
    const userAgent = req.headers['user-agent'] || '';

    return this.hackathonService.startSdkSession(
      appKey,
      body?.deviceId || '',
      rawIp,
      userAgent,
      body?.email,
      body?.name,
    );
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Post('sdk/heartbeat')
  async sdkHeartbeat(@Body() body: { sessionId: string }) {
    return this.hackathonService.recordSdkHeartbeat(body?.sessionId);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('sdk/sync-users')
  async sdkSyncUsers(
    @Headers('x-app-key') headerAppKey?: string,
    @Body() body?: { appKey?: string; emails?: string[]; users?: { email: string; name?: string }[] },
  ) {
    const appKey = headerAppKey || body?.appKey || '';
    return this.hackathonService.syncDeveloperUserEmails(appKey, {
      emails: body?.emails,
      users: body?.users,
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Get('leads')
  async getDeveloperLeads(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '50',
    @Query('developerId') developerId?: string,
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.getAdminDeveloperLeads(Number(page), Number(limit), developerId);
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Post('leads/broadcast-invite')
  async broadcastLeadsInvite(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
    @Body() body?: { onlyUnsent?: boolean },
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.broadcastInviteToDeveloperLeads(body?.onlyUnsent ?? true);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Get('participants')
  async getParticipants(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '20',
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.getAdminParticipants(Number(page), Number(limit));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Get('submissions')
  async getSubmissions(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '20',
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.getAdminSubmissions(Number(page), Number(limit));
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Post('participants/broadcast-whatsapp')
  async broadcastWhatsapp(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.broadcastOnboardingEmailToAllParticipants();
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Post('participants/broadcast-onboarding')
  async broadcastOnboarding(
    @Headers('x-team-key') teamKey?: string,
    @Query('team_key') queryTeamKey?: string,
  ) {
    const expectedKey = this.configService.get<string>('HACKATHON_TEAM_KEY') || 'mavuly_rocks_2026';
    const providedKey = teamKey || queryTeamKey;

    if (!providedKey || providedKey !== expectedKey) {
      throw new UnauthorizedException('Invalid team key.');
    }

    return this.hackathonService.broadcastOnboardingEmailToAllParticipants();
  }

  @Public()
  @Get('whatsapp')
  @Redirect()
  getWhatsappLink() {
    const url = this.configService.get<string>('WHATSAPP_GROUP_LINK') || 'https://chat.whatsapp.com/ClwFijiQ7Y8BBs7X04K81k';
    return { url, statusCode: 302 };
  }
}
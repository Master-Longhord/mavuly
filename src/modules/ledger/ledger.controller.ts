import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { WithdrawDto } from './dto/withdraw.dto';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { AccountType, Role } from '@prisma/client';

@Controller('ledger')
export class LedgerController {
    constructor(private readonly ledgerService: LedgerService) { }

    @Post('withdraw')
    requestWithdrawal(
        @CurrentUser('id') userId: string,
        @Body() dto: WithdrawDto
    ) {
        return this.ledgerService.requestWithdrawal(userId, dto);
    }

    @Get('transactions')
    getTransactionHistory(@CurrentUser('id') userId: string) {
        return this.ledgerService.getTransactionHistory(userId);
    }

    @Public()
    @Post('webhook/flutterwave')
    handleFlutterwaveWebhook(
        @Headers('verif-hash') signature: string,
        @Body() payload: any
    ) {
        return this.ledgerService.handleFlutterwaveWebhook(signature, payload);
    }

    @Public()
    @Get('sdk/config/:appId')
    getAppSdkConfig(
        @Headers('x-api-key') apiKey: string,
        @Param('appId') appId: string,
    ) {
        return this.ledgerService.getAppSdkConfig(apiKey, appId);
    }

    @Public()
    @Post('app-checkout')
    initializeAppPaymentCheckout(
        @Headers('x-api-key') apiKey: string,
        @Body()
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
        return this.ledgerService.initializeAppPaymentCheckout(apiKey, dto);
    }

    @Roles(AccountType.DEVELOPER)
    @Get('developer/revenue')
    getDeveloperRevenueDashboard(@CurrentUser('id') developerId: string) {
        return this.ledgerService.getDeveloperRevenueDashboard(developerId);
    }

    @Roles(Role.ADMIN)
    @Post('admin/record-app-revenue')
    recordAppRevenue(
        @Body()
        dto: {
            appId: string;
            grossAmountUsd: number;
            source: 'AD_REVENUE' | 'PLAY_STORE' | 'APP_STORE' | 'IN_APP_PURCHASE';
            description?: string;
            reference?: string;
        },
    ) {
        return this.ledgerService.settleAppRevenueEvent(
            dto.appId,
            dto.grossAmountUsd,
            dto.source,
            dto.description,
            dto.reference,
        );
    }

    @Roles(AccountType.DEVELOPER)
    @Get('escrow-history')
    getEscrowHistory(@CurrentUser('id') developerId: string) {
        return this.ledgerService.getEscrowHistory(developerId);
    }

    @Post('convert-coins')
    convertCoins(@CurrentUser('id') userId: string, @Body('coins') coins: number) {
        return this.ledgerService.convertCoinsToDollars(userId, coins);
    }

    @Roles(AccountType.DEVELOPER)
    @Get('billing')
    getDeveloperBilling(@CurrentUser('id') developerId: string) {
        return this.ledgerService.getDeveloperBilling(developerId);
    }

    @Roles(AccountType.DEVELOPER)
    @Post('deposit')
    initializeDeposit(
        @CurrentUser('id') developerId: string,
        @Body() dto: { amount: number; redirectUrl?: string }
    ) {
        return this.ledgerService.initializeDepositCheckout(developerId, dto.amount, dto.redirectUrl);
    }
}
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import * as path from 'path';
import * as fs from 'fs';

@Injectable()
export class MailService {
    private transporter: nodemailer.Transporter;

    constructor(private configService: ConfigService) {
        this.transporter = nodemailer.createTransport({
            host: this.configService.get<string>('SMTP_HOST'),
            port: this.configService.get<number>('SMTP_PORT'),
            secure: this.configService.get<number>('SMTP_PORT') === 465,
            auth: {
                user: this.configService.get<string>('SMTP_USER'),
                pass: this.configService.get<string>('SMTP_PASS'),
            },
        });
    }

    private getOptionalAttachment(sourceFilename: string, downloadFilename: string, contentType: string) {
        const rootFile = path.join(process.cwd(), sourceFilename);
        const prismaFile = path.join(process.cwd(), 'prisma', sourceFilename);
        const resolvedPath = fs.existsSync(rootFile) ? rootFile : fs.existsSync(prismaFile) ? prismaFile : null;

        if (!resolvedPath) {
            return [];
        }

        return [
            {
                filename: downloadFilename,
                path: resolvedPath,
                contentType,
            },
        ];
    }

    private getWinnerContractAttachment() {
        const docxAttachment = this.getOptionalAttachment(
            'winner-contract.docx',
            'Mavuly-Game-Publishing-Agreement.docx',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        );
        if (docxAttachment.length > 0) return docxAttachment;

        return this.getOptionalAttachment(
            'winner-contract.pdf',
            'Mavuly-Game-Publishing-Agreement.pdf',
            'application/pdf',
        );
    }

    async sendPasswordResetEmail(toEmail: string, resetLink: string) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'support@mavuly.com';

        const mailOptions = {
            from: `"Mavuly Support" <${fromEmail}>`,
            to: toEmail,
            subject: 'Reset Your Mavuly Password',
            html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eaeaea; border-radius: 10px;">
          <h2 style="color: #333;">Password Reset Request</h2>
          <p style="color: #555; line-height: 1.5;">We received a request to reset your password for your Mavuly account.</p>
          <p style="color: #555; line-height: 1.5;">Click the secure button below to choose a new password. This link is valid for 15 minutes.</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${resetLink}" style="background-color: #10b981; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold; display: inline-block;">Reset Password</a>
          </div>
          <p style="color: #777; font-size: 12px; line-height: 1.5;">If you did not request this, you can safely ignore this email. Your password will not be changed.</p>
        </div>
      `,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Email sent to ${toEmail} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }

    async sendVerificationEmail(toEmail: string, code: string) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'updates@mavuly.com';

        const mailOptions = {
            from: `"Mavuly" <${fromEmail}>`,
            to: toEmail,
            subject: 'Verify your Mavuly account',
            html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2>Welcome to Mavuly!</h2>
          <p>Your 6-digit verification code is:</p>
          <h1 style="letter-spacing: 5px; color: #10b981;">${code}</h1>
          <p>This code expires in 15 minutes.</p>
        </div>
      `,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Email sent to ${toEmail} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }

    async sendContactFormNotification(userEmail: string, subject: string, message: string) {
        const supportEmail = this.configService.get<string>('FROM_EMAIL') || 'support@mavuly.com';

        const mailOptions = {
            from: `"Mavuly Contact Form" <${supportEmail}>`,
            to: supportEmail,
            replyTo: userEmail,
            subject: `[Contact Request] ${subject}`,
            html: `
        <div style="font-family: Arial, sans-serif; padding: 20px;">
          <h3>New Message from Mavuly Contact Form</h3>
          <p><strong>From:</strong> ${userEmail}</p>
          <p><strong>Subject:</strong> ${subject}</p>
          <hr />
          <p style="white-space: pre-wrap;">${message}</p>
        </div>
      `,
        };

        try {
            await this.transporter.sendMail(mailOptions);
        } catch (error) {
            console.error('Failed to send contact form email to Admin:', error);
        }
    }

    async sendHackathonWelcomeEmail(email: string, name: string, whatsappLink: string) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'updates@mavuly.com';
        const attachments = this.getOptionalAttachment(
            'mavuly.pdf',
            'Mavuly-Submission-And-Tracking-Guide.pdf',
            'application/pdf',
        );

        const mailOptions = {
            from: `"Mavuly Hackathon" <${fromEmail}>`,
            to: email,
            subject: 'Welcome to the MAVULY HACKATHON 2026! 🎮',
            html: `
                <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto; color: #1f2937; line-height: 1.6;">
                    <h2>Hello ${name},</h2>
                    <p>You have successfully registered for the <strong>Mavuly Hackathon 2026!</strong></p>
                    <p>Your skills deserve an audience. Your creation deserves an opportunity.</p>
                    
                    <div style="background-color: #f3f4f6; padding: 15px; border-left: 4px solid #10b981; margin: 20px 0;">
                        <h3 style="margin-top: 0; color: #10b981;">⚠️ REQUIRED: Join the Official WhatsApp Group</h3>
                        <p>All hackathon announcements, onboarding details, and support will be communicated exclusively through our WhatsApp community.</p>
                        <a href="${whatsappLink}" style="display: inline-block; background-color: #25D366; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; font-weight: bold; margin-top: 10px;">Join WhatsApp Group Now</a>
                    </div>

                    <h3>Key Dates:</h3>
                    <ul>
                        <li><strong>Registration Deadline:</strong> 27 November 2026</li>
                        <li><strong>Hackathon Commencement:</strong> 30 November 2026</li>
                        <li><strong>Hackathon Submission Date:</strong> 6 December 2026 (11:59 PM WAT)</li>
                    </ul>
                    
                    <p>When your project is ready, submit it here by <strong>6 December 2026</strong>:<br/>
                    <a href="https://mavuly.com/hackathon/submit">https://mavuly.com/hackathon/submit</a></p>
                    
                    <p>Build it. Submit it. Get discovered.</p>
                    <p>Best regards,<br/>
                    <strong>The Mavuly Team</strong><br/>
                    <a href="https://mavuly.com">https://mavuly.com</a></p>
                </div>
            `,
            attachments,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Hackathon welcome email sent to ${email} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }

    async sendHackathonSubmissionGuideEmail(email: string) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'updates@mavuly.com';
        const attachments = this.getOptionalAttachment(
            'mavuly.pdf',
            'Mavuly-Submission-And-Tracking-Guide.pdf',
            'application/pdf',
        );

        const mailOptions = {
            from: `"The Mavuly Team" <${fromEmail}>`,
            to: email,
            subject: 'Mavuly Hackathon 2026: Submission & User Tracking Guide (Deadline: Sunday, 6th Dec)',
            text: `Hello everyone,\n\nPlease find attached our guide on how to submit your app or game and track your users.\n\nDeadline: Sunday, 6th December, 11:59 PM WAT.\n\nSubmit here: https://mavuly.com/hackathon/submit\n\nTo take part in the User Traction Challenge, choose one tracking method from the guide. If you have already submitted, you can still edit and update your entry.\n\nIf you need help, please reach us on the support channel.\n\nGood luck!\nThe Mavuly Team`,
            html: `
                <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto; color: #1f2937; line-height: 1.6;">
                    <p>Hello everyone,</p>
                    <p>Please find attached our guide on how to submit your app or game and track your users.</p>
                    <p><strong>Deadline:</strong> Sunday, 6th December, 11:59 PM WAT.</p>
                    <p><strong>Submit here:</strong> <a href="https://mavuly.com/hackathon/submit">https://mavuly.com/hackathon/submit</a></p>
                    <p>To take part in the User Traction Challenge, choose one tracking method from the guide. If you have already submitted, you can still edit and update your entry.</p>
                    <p>If you need help, please reach us on the support channel.</p>
                    <p>Good luck!<br/>
                    <strong>The Mavuly Team</strong></p>
                </div>
            `,
            attachments,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Hackathon submission guide email sent to ${email} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }

    async sendHackathonOnboardingEmail(email: string) {
        return this.sendHackathonSubmissionGuideEmail(email);
    }

    async sendHackathonSubmissionEmail(email: string, name: string, projectName: string) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'updates@mavuly.com';

        const mailOptions = {
            from: `"Mavuly Hackathon" <${fromEmail}>`,
            to: email,
            subject: `Submission Received: ${projectName} 🚀`,
            html: `
                <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto; color: #1f2937; line-height: 1.6;">
                    <h2>Congratulations ${name},</h2>
                    <p>We have officially received your final project submission: <strong>${projectName}</strong>!</p>
                    <p>Our team will review your application. Get ready to showcase your creation and attract real users.</p>
                    <p><strong>Key Hackathon Dates:</strong></p>
                    <ul>
                        <li><strong>Hackathon Commencement:</strong> 30 November 2026</li>
                        <li><strong>Hackathon Submission Date:</strong> 6 December 2026 (11:59 PM WAT)</li>
                    </ul>
                    <p>Keep an eye on the WhatsApp group for updates and next steps.</p>
                    <p>Best regards,<br/>
                    <strong>The Mavuly Team</strong><br/>
                    <a href="https://mavuly.com">https://mavuly.com</a></p>
                </div>
            `,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Hackathon submission email sent to ${email} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }

    async sendHackathonWinnerEmail(
        email: string,
        name: string,
        projectName: string,
        winnerRank: number | null,
        dashboardUrl: string = 'https://mavuly.com/winner-dashboard',
    ) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'updates@mavuly.com';
        const attachments = this.getWinnerContractAttachment();
        const rankText = winnerRank ? `#${winnerRank}` : 'an Official Winner';

        const mailOptions = {
            from: `"The Mavuly Team" <${fromEmail}>`,
            to: email,
            subject: `🏆 Congratulations! ${projectName} is a Mavuly Hackathon 2026 Winner`,
            html: `
                <div style="font-family: Arial, sans-serif; padding: 24px; max-width: 640px; margin: 0 auto; color: #1f2937; line-height: 1.65; border: 1px solid #e5e7eb; border-radius: 12px;">
                    <p>Hi ${name},</p>
                    <p>We are thrilled to officially announce that <strong>${projectName}</strong> has been selected as <strong>${rankText}</strong> of the <strong>Mavuly Hackathon 2026</strong>!</p>
                    <p>Your exclusive <strong>Mavuly Winner Publisher Dashboard</strong> is now unlocked on your account.</p>

                    <h3 style="color: #065f46; margin-top: 24px;">WHAT YOU CAN DO INSIDE YOUR WINNER DASHBOARD</h3>
                    <ul>
                        <li>Publish and host your app/game on Mavuly with $0 tester fees.</li>
                        <li>Submit your GitHub repository and store assets for Google Play and Apple App Store publishing.</li>
                        <li>Track your live user traction, active sessions and revenue share in real time.</li>
                        <li>Review and sign your Publishing Agreement.</li>
                        <li>Verify your bank account for payouts and prize disbursement.</li>
                    </ul>

                    <div style="text-align: center; margin: 28px 0;">
                        <a href="${dashboardUrl}" style="background-color: #10b981; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Open Your Winner Dashboard 🚀</a>
                        <p style="font-size: 13px; color: #6b7280; margin-top: 10px;">Log in using this email address at: <a href="${dashboardUrl}">${dashboardUrl}</a></p>
                    </div>

                    <h3 style="color: #111827; margin-top: 28px;">YOUR PUBLISHING AGREEMENT, IN PLAIN ENGLISH</h3>
                    <p>To publish your game on the Google Play Store and Apple App Store, we need you to sign our <strong>Game Publishing and Revenue Share Agreement</strong>, attached to this email and available in your dashboard. The agreement is with <strong>Donella</strong>, the parent company of <strong>Mavuly Tech LTD</strong>. Here is what the key terms mean:</p>

                    <ol style="padding-left: 20px;">
                        <li style="margin-bottom: 10px;"><strong>You own your game.</strong> You keep all rights to your game and source code. We only get a licence to build, host, publish and promote it.</li>
                        <li style="margin-bottom: 10px;"><strong>We publish exclusively.</strong> Donella is the exclusive publisher of your game for <strong>3 years</strong>, worldwide. You agree not to release the same game through another publisher or account during that time. The agreement then renews yearly unless either side gives 90 days' notice.</li>
                        <li style="margin-bottom: 10px;"><strong>You earn 60% of net revenue.</strong> Net revenue is what is left after Apple/Google's commission, payment gateway fees, refunds and chargebacks, and taxes. You receive 60% and Mavuly keeps 40%. For example, on a $10 in-app purchase where the Store takes 30% ($3.00), the net is $7.00: you receive $4.20 and Mavuly keeps $2.80. On $10 of ad revenue, with no Store fee, you receive $6.00.</li>
                        <li style="margin-bottom: 10px;"><strong>It costs you nothing.</strong> Mavuly pays the Apple and Google developer account fees, servers, hosting, DevOps and user acquisition, and none of these is deducted from your share.</li>
                        <li style="margin-bottom: 10px;"><strong>We handle the technical side.</strong> You never get access to our servers. You add Mavuly to your GitHub repository and submit your store assets in the dashboard, and we handle builds, deployment and Store publishing. Your games run on separate, resource-limited hosting so no app can affect another. Your source code stays confidential and is deleted from our systems if we part ways.</li>
                        <li style="margin-bottom: 10px;"><strong>You get paid transparently.</strong> You receive a revenue statement every <strong>quarter</strong> and payment within 30 days, with a right to audit our records once a year.</li>
                        <li style="margin-bottom: 10px;"><strong>Your responsibilities.</strong> Deliver a store-ready build, keep the game compliant with Store policies, fix critical bugs within 7 days and other bugs within 30 days, and confirm the game is your own original work.</li>
                        <li style="margin-bottom: 10px;"><strong>Your hackathon prize is separate.</strong> It is not deducted from your revenue share and has been paid to your bank accounts as confirmed on Friday, 18th December 2026.</li>
                        <li style="margin-bottom: 10px;"><strong>Leaving.</strong> Either side can end the agreement for serious unremedied breach. You keep earning your share on revenue received after the end, and we will help transfer your Store listing to your own developer account if you ask.</li>
                    </ol>

                    <p>The Agreement simply protects both sides: your source code and our platform details stay confidential.</p>
                    <p style="font-size: 13px; color: #6b7280;"><em>This is a summary to help you, not a replacement for the agreement itself. Please read the full document, and we encourage you to get your own legal advice before signing.</em></p>

                    <h3 style="color: #065f46; margin-top: 24px;">NEXT STEPS</h3>
                    <ol style="padding-left: 20px;">
                        <li>Read and sign the Publishing Agreement.</li>
                        <li>Submit your GitHub repository access and store assets in the dashboard.</li>
                        <li>Verify your bank account for payouts and prize disbursement.</li>
                    </ol>

                    <p>If you have any questions about your publisher onboarding or the agreement, reply directly to this email or reach out to the Mavuly team on WhatsApp at <strong>07059660161</strong> or in the group.</p>
                    <p>Welcome to the Mavuly Publisher family!<br/><br/>
                    <strong>The Mavuly Team</strong><br/>
                    <a href="https://mavuly.com">https://mavuly.com</a></p>
                </div>
            `,
            attachments,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Winner email sent to ${email} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }

    async sendPlayerMavulyInviteEmail(
        playerEmail: string,
        playerName: string | null,
        projectName: string,
        developerName: string,
        referralCode: string | null,
    ) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'updates@mavuly.com';
        const loginLink = referralCode
            ? `https://mavuly.com/register?ref=${referralCode}`
            : `https://mavuly.com/login`;
        const firstName = playerName ? playerName.trim().split(' ')[0] : 'there';

        const mailOptions = {
            from: `"The Mavuly Team" <${fromEmail}>`,
            to: playerEmail,
            subject: 'Welcome to Mavuly — Earn Mavuly Coins & Rewards! 🎮',
            html: `
                <div style="font-family: Arial, sans-serif; padding: 24px; max-width: 600px; margin: 0 auto; color: #1f2937; line-height: 1.65; border: 1px solid #e5e7eb; border-radius: 12px;">
                    <p>Hi ${firstName},</p>
                    <p>Welcome to <strong>Mavuly</strong>! You joined to test your developer friend's hackathon app${projectName ? ` (<strong>${projectName}</strong>)` : ''}, and your support helps them improve it and gain traction.</p>
                    <p>There's more for you here too.</p>

                    <div style="background-color: #ecfdf5; padding: 14px 18px; border-left: 4px solid #10b981; margin: 20px 0;">
                        <h3 style="margin: 0 0 4px; color: #065f46;">Earn Mavuly Coins</h3>
                        <p style="margin: 0; font-weight: bold; color: #111827;">1,000 Mavuly Coins = $1</p>
                    </div>

                    <h3 style="color: #111827;">Boost your balance with referrals</h3>
                    <p>Invite friends with your personal referral link. Every successful referral earns you <strong>50 Mavuly Coins</strong> (and your friend gets <strong>25 Mavuly Coins</strong>). The more friends who join, the more you can earn.</p>
                    <p>A successful referral means your friend signs up with your link, verifies their email, and links a unique phone number.</p>
                    <p>You can track your referrals and coin balance on your dashboard.</p>

                    <h3 style="color: #111827;">Get started</h3>
                    <ol style="padding-left: 20px;">
                        <li>Log in or create your account: <a href="${loginLink}">${loginLink}</a></li>
                        <li>Test your friend's app and share your honest feedback.</li>
                        <li>Copy your referral link from your dashboard.</li>
                        <li>Share it with friends and watch your coins grow.</li>
                    </ol>

                    <div style="text-align: center; margin: 28px 0;">
                        <a href="${loginLink}" style="background-color: #10b981; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Start Earning 🚀</a>
                    </div>

                    <p>Welcome aboard,<br/>
                    <strong>The Mavuly Team</strong><br/>
                    <a href="https://mavuly.com">https://mavuly.com</a></p>
                </div>
            `,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Tester welcome email sent to ${playerEmail} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }
}
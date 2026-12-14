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

    private getHackathonPdfAttachment(downloadFilename: string) {
        const rootPdf = path.join(process.cwd(), 'mavuly.pdf');
        const prismaPdf = path.join(process.cwd(), 'prisma', 'mavuly.pdf');
        const resolvedPath = fs.existsSync(rootPdf) ? rootPdf : fs.existsSync(prismaPdf) ? prismaPdf : null;

        if (!resolvedPath) {
            console.warn('⚠️ WARNING: mavuly.pdf not found in project root!');
            return [];
        }

        return [
            {
                filename: downloadFilename,
                path: resolvedPath,
                contentType: 'application/pdf',
            },
        ];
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
        const attachments = this.getHackathonPdfAttachment('Mavuly-Submission-And-Tracking-Guide.pdf');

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
        const attachments = this.getHackathonPdfAttachment('Mavuly-Submission-And-Tracking-Guide.pdf');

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

    async sendPlayerMavulyInviteEmail(
        playerEmail: string,
        playerName: string | null,
        projectName: string,
        developerName: string,
        referralCode: string | null,
    ) {
        const fromEmail = this.configService.get<string>('FROM_EMAIL') || 'updates@mavuly.com';
        const signupLink = referralCode
            ? `https://mavuly.com/register?ref=${referralCode}`
            : `https://mavuly.com/register`;

        const greetingName = playerName || 'there';

        const mailOptions = {
            from: `"Mavuly" <${fromEmail}>`,
            to: playerEmail,
            subject: "You're Invited to Mavuly: Play Games, Test Apps & Earn Real Rewards (+50 Free KudiCoins)",
            text: `Hi ${greetingName},\n\nThank you for trying out ${projectName} by ${developerName} during the Mavuly Hackathon 2026.\n\nAs a thank-you for supporting an independent developer, we have reserved +50 Free KudiCoins for you on Mavuly so you can jump straight into your first match at no cost.\n\nWhat You Get When You Join Mavuly:\n- Live Multiplayer & 1v1 Arcade: Compete in Ludo, Whot, Uno, Monopoly, Word Clash, Math Duel, Trivia Rush, Tile Match, and Snooker against real players or solo.\n- Earn USD Testing New Apps: Try upcoming apps and games from African and global developers, share honest feedback, and earn real USD directly in your wallet.\n- Fast Bank Withdrawals: Convert your KudiCoins to USD (1,000 KudiCoins = $1.00) and withdraw straight to any Nigerian bank account via Flutterwave with simple bank-account verification.\n- Free Daily Rewards: Play without depositing - claim +20 Daily Login Coins, complete Daily Quests, and access free coin refills whenever your balance runs low.\n\nJoin Mavuly & Claim +50 Free Coins: ${signupLink}\n\nWe look forward to seeing you on Mavuly.\n\nBest regards,\nThe Mavuly Team\nhttps://mavuly.com`,
            html: `
                <div style="font-family: Arial, sans-serif; padding: 24px; max-width: 600px; margin: 0 auto; color: #1f2937; line-height: 1.6; border: 1px solid #e5e7eb; border-radius: 12px; background-color: #ffffff;">
                    <div style="text-align: center; margin-bottom: 20px;">
                        <span style="display: inline-block; background-color: #ecfdf5; color: #059669; font-size: 12px; font-weight: bold; padding: 6px 14px; border-radius: 999px; letter-spacing: 0.5px;">MAVULY GAMING &amp; QA MARKETPLACE</span>
                    </div>

                    <h2 style="color: #111827; margin-top: 0; text-align: center;">Play Games. Test New Apps. Get Paid.</h2>

                    <p>Hi ${greetingName},</p>
                    <p>Thank you for trying out <strong>${projectName}</strong> by <strong>${developerName}</strong> during the <strong>Mavuly Hackathon 2026</strong>.</p>
                    <p>As a thank-you for supporting an independent developer, we have reserved <strong>+50 Free KudiCoins</strong> for you on <strong>Mavuly</strong> so you can jump straight into your first match at no cost.</p>

                    <div style="background-color: #f9fafb; border: 1px solid #e5e7eb; border-radius: 10px; padding: 18px; margin: 22px 0;">
                        <h3 style="margin-top: 0; color: #111827; font-size: 16px;">What You Get When You Join Mavuly:</h3>
                        <ul style="padding-left: 18px; margin-bottom: 0;">
                            <li style="margin-bottom: 10px;"><strong>Live Multiplayer &amp; 1v1 Arcade:</strong> Compete in Ludo, Whot, Uno, Monopoly, Word Clash, Math Duel, Trivia Rush, Tile Match, and Snooker against real players or solo.</li>
                            <li style="margin-bottom: 10px;"><strong>Earn USD Testing New Apps:</strong> Try upcoming apps and games from African and global developers, share honest feedback, and earn real USD directly in your wallet.</li>
                            <li style="margin-bottom: 10px;"><strong>Fast Bank Withdrawals:</strong> Convert your KudiCoins to USD (<strong>1,000 KudiCoins = $1.00</strong>) and withdraw straight to any Nigerian bank account via Flutterwave with simple bank-account verification.</li>
                            <li style="margin-bottom: 0;"><strong>Free Daily Rewards:</strong> Play without depositing—claim <strong>+20 Daily Login Coins</strong>, complete Daily Quests, and access free coin refills whenever your balance runs low.</li>
                        </ul>
                    </div>

                    <div style="text-align: center; margin: 28px 0;">
                        <a href="${signupLink}" style="background-color: #10b981; color: #ffffff; padding: 15px 30px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 16px; display: inline-block;">Join Mavuly &amp; Claim +50 Free Coins</a>
                    </div>

                    <p style="font-size: 13px; color: #6b7280; text-align: center;">
                        Or open this invite link in your browser:<br/>
                        <a href="${signupLink}" style="color: #059669;">${signupLink}</a>
                    </p>

                    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />

                    <p style="font-size: 13px; color: #6b7280; margin-bottom: 0;">
                        We look forward to seeing you on Mavuly.<br/><br/>
                        Best regards,<br/>
                        <strong>The Mavuly Team</strong> &bull; <a href="https://mavuly.com" style="color: #059669;">https://mavuly.com</a>
                    </p>
                </div>
            `,
        };

        try {
            const info = await this.transporter.sendMail(mailOptions);
            console.log(`✅ BREVO SUCCESS: Player invite email sent to ${playerEmail} (Message ID: ${info.messageId})`);
        } catch (error) {
            console.error('❌ BREVO ERROR:', error);
        }
    }
}
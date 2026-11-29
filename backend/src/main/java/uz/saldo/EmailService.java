package uz.saldo;

import jakarta.mail.MessagingException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpStatus;
import org.springframework.mail.MailException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;
import org.springframework.web.util.HtmlUtils;
import org.springframework.web.util.UriComponentsBuilder;

@Service
class EmailService {
    private final JavaMailSender sender;
    private final String from;
    private final String layout;
    private final String publicUrl;
    private final String verificationPath;

    EmailService(JavaMailSender sender, @Value("${saldo.mail-from}") String from,
                 @Value("${saldo.public-url}") String publicUrl,
                 @Value("${saldo.email-verification-path}") String verificationPath,
                 @Value("classpath:email-layout.html") Resource layout) throws IOException {
        this.sender = sender;
        this.from = from;
        this.publicUrl = publicUrl;
        this.verificationPath = verificationPath;
        this.layout = layout.getContentAsString(StandardCharsets.UTF_8);
    }

    void sendVerification(String recipient, String fullName, String token) {
        String url = UriComponentsBuilder.fromUriString(publicUrl)
                .path(verificationPath).queryParam("token", token)
                .build().toUriString();
        send(recipient, new Content("Подтвердите почту в Saldo", "Подтвердите e-mail",
                "Здравствуйте, " + fullName + "! Подтвердите адрес, чтобы войти в свой аккаунт Saldo.",
                "Подтвердить e-mail", url,
                "Ссылка действует 24 часа. Если вы не регистрировались в Saldo, проигнорируйте это письмо."));
    }

    private record Content(String subject, String title, String message, String action, String url, String note) {}

    private void send(String recipient, Content content) {
        String url = escape(content.url());
        String html = layout.formatted(escape(content.subject()), escape(content.title()), escape(content.message()),
                url, escape(content.action()), escape(content.note()), url, url);
        String plain = content.title() + "\n\n" + content.message() + "\n\n" + content.action() + "\n"
                + content.url() + "\n\n" + content.note();
        try {
            var message = sender.createMimeMessage();
            var helper = new MimeMessageHelper(message, true, StandardCharsets.UTF_8.name());
            helper.setFrom(from);
            helper.setTo(recipient);
            helper.setSubject(content.subject());
            helper.setText(plain, html);
            sender.send(message);
        } catch (MessagingException | MailException exception) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "Verification email could not be sent");
        }
    }

    private static String escape(String value) {
        return HtmlUtils.htmlEscape(value);
    }
}

package uz.saldo;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import javax.imageio.ImageIO;
import org.springframework.http.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import uz.saldo.EntryController.Kind;

@RestController
@RequestMapping("/api/categories")
class CategoryController {
    private static final String COLUMNS = "id, kind, name, image IS NOT NULL AS has_image";
    private final JdbcClient db;

    CategoryController(JdbcClient db) {
        this.db = db;
    }

    record Input(@NotBlank @Size(max = 100) String name, @NotNull Kind kind) {}
    record Rename(@NotBlank @Size(max = 100) String name) {}
    record Category(UUID id, Kind kind, String name, boolean hasImage) {}
    record Image(byte[] image, String imageType) {}

    @GetMapping
    OwnedQuery.Page<Category> list(@AuthenticationPrincipal Jwt jwt,
                                   @RequestParam(required = false) Kind kind,
                                   @RequestParam(required = false) String name,
                                   @RequestParam(defaultValue = "name") String sort,
                                   @RequestParam(defaultValue = "asc") String direction,
                                   @RequestParam(defaultValue = "0") int page,
                                   @RequestParam(defaultValue = "20") int size) {
        return new OwnedQuery("categories", jwt).filter("kind =", kind == null ? null : kind.name())
                .filter("lower(name) LIKE", name == null ? null : substringPattern(name))
                .page(db, COLUMNS, Category.class, Map.of("name", "lower(name)", "kind", "kind"),
                        sort, direction, page, size);
    }

    @GetMapping("/{id}")
    Category get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return owned("SELECT " + COLUMNS + " FROM categories", jwt, id)
                .query(Category.class).optional().orElseThrow(ApiException::notFound);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    Category create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody Input input) {
        return db.sql("""
                INSERT INTO categories (id, user_id, kind, name) VALUES (:id, :owner, :kind, :name)
                RETURNING
                """ + COLUMNS).param("id", UUID.randomUUID()).param("owner", OwnedQuery.owner(jwt))
                .param("kind", input.kind().name()).param("name", input.name().strip()).query(Category.class).single();
    }

    @PutMapping("/{id}")
    Category rename(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @Valid @RequestBody Rename input) {
        return db.sql("UPDATE categories SET name = :name WHERE id = :id AND user_id = :owner RETURNING " + COLUMNS)
                .param("id", id).param("owner", OwnedQuery.owner(jwt)).param("name", input.name().strip())
                .query(Category.class).optional().orElseThrow(ApiException::notFound);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        requireUpdated(owned("DELETE FROM categories", jwt, id).update());
    }

    @PutMapping(value = "/{id}/image", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void upload(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                @RequestParam("file") MultipartFile file) throws IOException {
        byte[] bytes = file.getBytes();
        String mediaType = imageType(bytes);
        requireUpdated(owned("UPDATE categories SET image = :image, image_type = :type", jwt, id)
                .param("image", bytes).param("type", mediaType).update());
    }

    @GetMapping("/{id}/image")
    ResponseEntity<byte[]> image(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        var image = db.sql("""
                SELECT image, image_type FROM categories WHERE id = :id AND user_id = :owner AND image IS NOT NULL
                """).param("id", id).param("owner", OwnedQuery.owner(jwt))
                .query(Image.class).optional().orElseThrow(ApiException::notFound);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .contentType(MediaType.parseMediaType(image.imageType())).body(image.image());
    }

    @DeleteMapping("/{id}/image")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void removeImage(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        requireUpdated(owned("UPDATE categories SET image = NULL, image_type = NULL", jwt, id).update());
    }

    private JdbcClient.StatementSpec owned(String sql, Jwt jwt, UUID id) {
        return db.sql(sql + " WHERE id = :id AND user_id = :owner")
                .param("id", id).param("owner", OwnedQuery.owner(jwt));
    }

    private static String substringPattern(String name) {
        String literal = name.toLowerCase(Locale.ROOT)
                .replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
        return "%" + literal + "%";
    }

    private static void requireUpdated(int count) {
        if (count == 0) {
            throw ApiException.notFound();
        }
    }

    private static String imageType(byte[] bytes) {
        try (var stream = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
            var readers = ImageIO.getImageReaders(stream);
            if (readers.hasNext()) {
                var reader = readers.next();
                try {
                    String type = switch (reader.getFormatName()) {
                        case "png" -> "image/png";
                        case "JPEG", "jpeg" -> "image/jpeg";
                        default -> throw ApiException.badRequest("Only PNG and JPEG are supported");
                    };
                    reader.setInput(stream);
                    int width = reader.getWidth(0);
                    int height = reader.getHeight(0);
                    if (width < 1 || height < 1 || width > 2048 || height > 2048) {
                        throw ApiException.badRequest("Image dimensions must be within 2048 × 2048");
                    }
                    reader.read(0);
                    return type;
                } finally {
                    reader.dispose();
                }
            }
        } catch (IOException exception) {
            throw ApiException.badRequest("Invalid image");
        }
        throw ApiException.badRequest("Only PNG and JPEG are supported");
    }
}

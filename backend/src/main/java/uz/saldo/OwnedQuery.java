package uz.saldo;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.oauth2.jwt.Jwt;

final class OwnedQuery {
    private final String table;
    private final Map<String, Object> parameters = new LinkedHashMap<>();
    private final List<String> conditions = new ArrayList<>();
    private String tieBreaker;

    OwnedQuery(String table, Jwt jwt) {
        this.table = table;
        filter("user_id =", owner(jwt));
    }

    static UUID owner(Jwt jwt) {
        return UUID.fromString(jwt.getSubject());
    }

    OwnedQuery filter(String expression, Object value) {
        if (value != null) {
            String parameter = "p" + parameters.size();
            conditions.add(expression + " :" + parameter);
            parameters.put(parameter, value);
        }
        return this;
    }

    OwnedQuery tieBreaker(String column) {
        tieBreaker = column;
        return this;
    }

    <T> Page<T> page(JdbcClient db, String columns, Class<T> type, Map<String, String> allowedSort,
                     String sort, String direction, int page, int size) {
        String order = allowedSort.get(sort);
        if (order == null || !List.of("asc", "desc").contains(direction)) {
            throw ApiException.badRequest("Unsupported sort or direction");
        }
        if (page < 0 || size < 1 || size > 100) {
            throw ApiException.badRequest("page must be nonnegative and size must be between 1 and 100");
        }
        String from = " FROM " + table + " WHERE " + String.join(" AND ", conditions);
        long total = db.sql("SELECT count(*)" + from).params(parameters).query(Long.class).single();
        String tieOrder = tieBreaker == null ? "" : ", " + tieBreaker + " " + direction
                + ("desc".equals(direction) ? " NULLS LAST" : " NULLS FIRST");
        var items = db.sql("SELECT " + columns + from + " ORDER BY " + order + " " + direction + tieOrder
                        + ", id ASC LIMIT :limit OFFSET :offset")
                .params(parameters).param("limit", size).param("offset", (long) page * size).query(type).list();
        return new Page<>(items, page, size, total);
    }

    record Page<T>(List<T> items, int page, int size, long totalElements) {}
}

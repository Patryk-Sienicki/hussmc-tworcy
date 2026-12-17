package pl.tworcy.service;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Optional;

/** Sprawdzanie VPN/proxy przez proxycheck.io. Pusty Optional = błąd API. */
public final class VpnChecker {

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();

    public Optional<Boolean> isProxy(String ip, String key) {
        try {
            String url = "https://proxycheck.io/v2/" + URLEncoder.encode(ip, StandardCharsets.UTF_8) + "?vpn=1"
                    + (key == null || key.isBlank() ? "" : "&key=" + URLEncoder.encode(key, StandardCharsets.UTF_8));
            HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(5)).GET().build();
            HttpResponse<String> res = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (res.statusCode() != 200) return Optional.empty();
            JsonObject json = JsonParser.parseString(res.body()).getAsJsonObject();
            if (!json.has(ip)) return Optional.empty();
            JsonObject info = json.getAsJsonObject(ip);
            return Optional.of(info.has("proxy") && "yes".equalsIgnoreCase(info.get("proxy").getAsString()));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Optional.empty();
        } catch (Exception e) {
            return Optional.empty();
        }
    }
}

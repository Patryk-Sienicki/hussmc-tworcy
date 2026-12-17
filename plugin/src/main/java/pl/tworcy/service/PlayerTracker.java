package pl.tworcy.service;

import com.mongodb.client.model.UpdateOneModel;
import com.mongodb.client.model.UpdateOptions;
import com.mongodb.client.model.Updates;
import com.mongodb.client.model.WriteModel;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import org.bson.Document;
import org.slf4j.Logger;
import pl.tworcy.Tworcy;
import pl.tworcy.util.IpUtil;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

import static com.mongodb.client.model.Filters.eq;

/**
 * Liczy czas gry (poza serwerami logowania) i zapisuje historię adresów IP.
 * Adres trafia do historii dopiero, gdy gracz przejdzie dalej niż serwer logowania,
 * czyli po zalogowaniu - inaczej ktoś mógłby wejść na cudzy nick i "dopisać" mu swoje IP.
 */
public final class PlayerTracker {

    public static final int TICK_SECONDS = 60;

    private final Tworcy plugin;
    private final ProxyServer proxy;
    private final Logger logger;

    public PlayerTracker(Tworcy plugin) {
        this.plugin = plugin;
        this.proxy = plugin.proxy();
        this.logger = plugin.logger();
    }

    public static String key(String name) {
        return name.toLowerCase(Locale.ROOT);
    }

    /** Gracz trafił na serwer, który nie jest serwerem logowania. */
    public void recordAuthenticated(Player player) {
        String salt = plugin.ipSalt();
        var address = player.getRemoteAddress().getAddress();
        Date now = new Date();
        plugin.db().players.updateOne(eq("_id", key(player.getUsername())),
                Updates.combine(
                        Updates.set("name", player.getUsername()),
                        Updates.set("uuid", player.getUniqueId().toString()),
                        Updates.set("lastSeen", now),
                        Updates.addToSet("ipHashes", IpUtil.hashIp(salt, address)),
                        Updates.addToSet("subnetHashes", IpUtil.hashSubnet(salt, address)),
                        Updates.setOnInsert("firstJoin", now),
                        Updates.setOnInsert("playtime", 0L)),
                new UpdateOptions().upsert(true));
    }

    /** Wywoływane co minutę: dolicza czas graczom, którzy nie stoją na serwerze logowania. */
    public void tick() {
        List<WriteModel<Document>> ops = new ArrayList<>();
        Date now = new Date();
        for (Player player : proxy.getAllPlayers()) {
            var server = player.getCurrentServer();
            if (server.isEmpty()) continue;
            if (plugin.config().isLoginServer(server.get().getServerInfo().getName())) continue;
            ops.add(new UpdateOneModel<>(eq("_id", key(player.getUsername())),
                    Updates.combine(Updates.inc("playtime", (long) TICK_SECONDS), Updates.set("lastSeen", now)),
                    new UpdateOptions().upsert(true)));
        }
        if (ops.isEmpty()) return;
        try {
            plugin.db().players.bulkWrite(ops);
        } catch (Exception e) {
            logger.warn("Nie udało się zapisać czasu gry: {}", e.getMessage());
        }
    }

    public boolean onLoginServer(Player player) {
        return player.getCurrentServer()
                .map(s -> plugin.config().isLoginServer(s.getServerInfo().getName()))
                .orElse(true);
    }
}

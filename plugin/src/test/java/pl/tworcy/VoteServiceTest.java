package pl.tworcy;

import com.velocitypowered.api.proxy.Player;
import org.bson.Document;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.slf4j.helpers.NOPLogger;
import pl.tworcy.config.PluginConfig;
import pl.tworcy.config.YamlFile;
import pl.tworcy.db.Database;
import pl.tworcy.service.AdminService;
import pl.tworcy.service.PlayerTracker;
import pl.tworcy.service.VoteService;
import pl.tworcy.service.VoteService.Result;
import pl.tworcy.util.Docs;
import pl.tworcy.util.IpUtil;

import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.util.Date;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static com.mongodb.client.model.Filters.eq;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Test logiki głosowania na prawdziwym MongoDB (wymaga mongod na 127.0.0.1:27017). */
class VoteServiceTest {

    static Tworcy plugin;
    static Database db;
    static VoteService votes;
    static AdminService admin;

    @BeforeAll
    static void setup() throws Exception {
        db = new Database("mongodb://127.0.0.1:27017", "tworcy_junit");
        dropAll();
        db.ensureIndexes();

        PluginConfig cfg = new PluginConfig(YamlFile.ofString("""
                serwery-logowania: [auth]
                glosowanie:
                  minimalny-czas-gry-minuty: 30
                  limit-glosow-na-ip: 1
                  blokuj-ip-tworcy: true
                  blokuj-podsiec: false
                """));
        plugin = new Tworcy(null, NOPLogger.NOP_LOGGER, Path.of("/tmp"));
        set("config", cfg);
        set("db", db);
        set("ipSalt", db.ipSalt());
        set("tracker", new PlayerTracker(plugin));
        votes = new VoteService(plugin);
        admin = new AdminService(plugin);
        set("votes", votes);
        set("admin", admin);

        db.creators.insertOne(new Document("_id", "tworcax").append("name", "TworcaX").append("userId", "222")
                .append("platform", "tiktok").append("url", "https://www.tiktok.com/@x").append("status", "active")
                .append("votesTotal", 0).append("votesAvailable", 0).append("votesReserved", 0).append("votesPaid", 0)
                .append("live", new Document("active", false)));
        // twórca grał z 1.1.1.1
        db.players.insertOne(new Document("_id", "tworcax").append("name", "TworcaX").append("playtime", 99999L)
                .append("ipHashes", List.of(IpUtil.hashIp(plugin.ipSalt(), InetAddress.getByName("1.1.1.1")))));
        votes.refreshCreators();
    }

    @AfterAll
    static void tearDown() {
        dropAll();
        db.close();
    }

    static void dropAll() {
        db.players.drop(); db.users.drop(); db.creators.drop(); db.votes.drop(); db.linkCodes.drop();
        db.events.drop(); db.audit.drop(); db.meta.drop(); db.payouts.drop();
    }

    static void set(String field, Object value) throws Exception {
        Field f = Tworcy.class.getDeclaredField(field);
        f.setAccessible(true);
        f.set(plugin, value);
    }

    static Player player(String name, String ip) {
        UUID id = UUID.nameUUIDFromBytes(("OfflinePlayer:" + name).getBytes());
        return (Player) Proxy.newProxyInstance(Player.class.getClassLoader(), new Class[]{Player.class}, (p, m, a) -> switch (m.getName()) {
            case "getUsername" -> name;
            case "getUniqueId" -> id;
            case "getRemoteAddress" -> new InetSocketAddress(InetAddress.getByName(ip), 50000);
            case "getCurrentServer" -> Optional.empty();
            case "hashCode" -> id.hashCode();
            case "equals" -> p == a[0];
            case "toString" -> name;
            default -> throw new UnsupportedOperationException(m.getName());
        });
    }

    static void playtime(String name, long seconds) {
        db.players.updateOne(eq("_id", name.toLowerCase()),
                new Document("$set", new Document("playtime", seconds).append("name", name)),
                new com.mongodb.client.model.UpdateOptions().upsert(true));
    }

    static Document creator() {
        return db.creators.find(eq("_id", "tworcax")).first();
    }

    @Test
    void fullFlow() {
        Player v1 = player("Gracz1", "10.0.0.1");

        // za mało czasu gry
        var out = votes.vote(v1, "tworcax");
        assertEquals(Result.PLAYTIME, out.result());
        assertEquals(30, out.missingMinutes());

        playtime("Gracz1", 1800);
        assertEquals(Result.OK, votes.vote(v1, "tworcax").result());
        assertEquals(1, Docs.num(creator(), "votesTotal"));
        assertEquals(1, Docs.num(creator(), "votesAvailable"));

        // drugi raz, także inną wielkością liter nicku
        assertEquals(Result.ALREADY, votes.vote(v1, "tworcax").result());
        assertEquals(Result.ALREADY, votes.vote(player("gracz1", "10.0.0.99"), "TWORCAX").result());

        // inne konto, to samo IP
        playtime("Alt1", 1800);
        assertEquals(Result.IP_LIMIT, votes.vote(player("Alt1", "10.0.0.1"), "tworcax").result());

        // z IP twórcy
        playtime("Alt2", 1800);
        assertEquals(Result.CREATOR_IP, votes.vote(player("Alt2", "1.1.1.1"), "tworcax").result());

        // alt, który kiedyś grał z IP twórcy, a teraz z innego
        playtime("Alt3", 1800);
        db.players.updateOne(eq("_id", "alt3"), new Document("$set", new Document("ipHashes",
                List.of(IpUtil.hashIp(plugin.ipSalt(), addr("1.1.1.1"))))));
        assertEquals(Result.CREATOR_IP, votes.vote(player("Alt3", "10.9.9.9"), "tworcax").result());

        // na siebie / nieistniejący
        assertEquals(Result.SELF, votes.vote(player("TworcaX", "10.5.5.5"), "tworcax").result());
        assertEquals(Result.NO_CREATOR, votes.vote(v1, "nieistnieje").result());

        // 34 kolejnych graczy
        for (int i = 0; i < 34; i++) {
            String n = "Nowy" + i;
            playtime(n, 2000);
            assertEquals(Result.OK, votes.vote(player(n, "10.1." + i + ".5"), "tworcax").result(), n);
        }
        assertEquals(35, Docs.num(creator(), "votesTotal"));
        assertEquals(35, db.votes.countDocuments());
        assertEquals(35, db.events.countDocuments(eq("type", "vote")));

        // podsieć: ten sam /24 co Nowy0 - przechodzi, ale z flagą
        playtime("Sasiad", 2000);
        assertEquals(Result.OK, votes.vote(player("Sasiad", "10.1.0.77"), "tworcax").result());
        assertEquals(List.of("podsiec"), db.votes.find(eq("voter", "sasiad")).first().getList("flags", String.class));

        // admin: unieważnienie -> gracz może zagłosować ponownie
        assertTrue(admin.invalidate("Admin", "Gracz1", false).contains("Unieważniono"));
        assertEquals(35, Docs.num(creator(), "votesTotal"));
        assertEquals(Result.OK, votes.vote(v1, "tworcax").result());
        assertEquals(36, Docs.num(creator(), "votesTotal"));

        // unieważnienie z blokadą
        admin.invalidate("Admin", "Nowy1", true);
        assertEquals(Result.BLOCKED, votes.vote(player("Nowy1", "10.1.1.5"), "tworcax").result());

        // admin: usuń 30 głosów (np. po ręcznej wypłacie), potem więcej niż jest -> 0
        admin.votes("Admin", "tworcax", "usun", 30);
        assertEquals(5, Docs.num(creator(), "votesAvailable"));
        admin.votes("Admin", "tworcax", "usun", 1000);
        assertEquals(0, Docs.num(creator(), "votesAvailable"));
        assertEquals(0, Docs.num(creator(), "votesTotal"));
        admin.votes("Admin", "tworcax", "dodaj", 40);
        admin.votes("Admin", "tworcax", "ustaw", 12);
        assertEquals(12, Docs.num(creator(), "votesAvailable"));
        assertEquals(12, Docs.num(creator(), "votesTotal"));

        // zawieszenie
        admin.setStatus("Admin", "tworcax", "suspended");
        playtime("Pozny", 2000);
        assertEquals(Result.SUSPENDED, votes.vote(player("Pozny", "10.7.7.7"), "tworcax").result());
        admin.setStatus("Admin", "tworcax", "active");

        // reset
        admin.reset("Admin", "tworcax");
        assertEquals(0, Docs.num(creator(), "votesTotal"));
        assertTrue(db.audit.countDocuments() >= 6);
    }

    @Test
    void linkCode() {
        db.users.insertOne(new Document("_id", "333").append("username", "kasia"));
        db.linkCodes.insertOne(new Document("_id", "123456").append("userId", "333").append("createdAt", new Date()));
        Player p = player("Kasia", "10.3.3.3");
        assertEquals(VoteService.LinkResult.BAD_CODE, votes.link(p, "000000").result());
        assertEquals(VoteService.LinkResult.OK, votes.link(p, "123456").result());
        assertEquals("kasia", db.users.find(eq("_id", "333")).first().getString("mc"));
        assertEquals("333", db.players.find(eq("_id", "kasia")).first().getString("userId"));
        // kod jest jednorazowy
        assertEquals(VoteService.LinkResult.BAD_CODE, votes.link(p, "123456").result());
        // drugie konto web nie może przejąć tego samego MC
        db.users.insertOne(new Document("_id", "444").append("username", "ktos"));
        db.linkCodes.insertOne(new Document("_id", "654321").append("userId", "444").append("createdAt", new Date()));
        assertEquals(VoteService.LinkResult.PLAYER_LINKED, votes.link(p, "654321").result());
        // wygasły kod
        db.linkCodes.insertOne(new Document("_id", "111222").append("userId", "444")
                .append("createdAt", new Date(System.currentTimeMillis() - 10 * 60_000)));
        assertEquals(VoteService.LinkResult.BAD_CODE, votes.link(player("Inny", "10.4.4.4"), "111222").result());
    }

    static InetAddress addr(String s) {
        try { return InetAddress.getByName(s); } catch (Exception e) { throw new RuntimeException(e); }
    }
}

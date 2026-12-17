package pl.tworcy.service;

import com.mongodb.ErrorCategory;
import com.mongodb.MongoWriteException;
import com.mongodb.client.model.FindOneAndUpdateOptions;
import com.mongodb.client.model.ReturnDocument;
import com.mongodb.client.model.Sorts;
import com.mongodb.client.model.Updates;
import com.velocitypowered.api.proxy.Player;
import org.bson.Document;
import pl.tworcy.Tworcy;
import pl.tworcy.config.PluginConfig;
import pl.tworcy.util.Docs;
import pl.tworcy.util.IpUtil;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

import static com.mongodb.client.model.Filters.and;
import static com.mongodb.client.model.Filters.eq;
import static com.mongodb.client.model.Filters.in;

/**
 * Logika głosowania. Wszystkie wywołania idą przez jeden wątek (Tworcy#voteExecutor),
 * więc dwa głosy z tego samego IP w tej samej milisekundzie nie przejdą obok siebie.
 */
public final class VoteService {

    public enum Result { OK, NO_CREATOR, SUSPENDED, SELF, ALREADY, BLOCKED, PLAYTIME, IP_LIMIT, CREATOR_IP, VPN, ERROR }

    public record Outcome(Result result, String creatorName, long missingMinutes) {
        static Outcome of(Result r) { return new Outcome(r, "", 0); }
        static Outcome of(Result r, String creator) { return new Outcome(r, creator, 0); }
    }

    public record CreatorEntry(String key, String name, boolean active, boolean live) { }

    private record Pending(String creatorKey, long expiresAt) { }

    private final Tworcy plugin;
    private final VpnChecker vpn = new VpnChecker();
    private final Map<UUID, Pending> pending = new ConcurrentHashMap<>();
    private volatile List<CreatorEntry> creatorCache = new CopyOnWriteArrayList<>();

    public VoteService(Tworcy plugin) {
        this.plugin = plugin;
    }

    // ------------------------------------------------------------------ cache twórców

    public void refreshCreators() {
        List<CreatorEntry> list = new ArrayList<>();
        for (Document d : plugin.db().creators.find().sort(Sorts.descending("votesTotal"))) {
            Document live = d.get("live", Document.class);
            list.add(new CreatorEntry(d.getString("_id"), d.getString("name"),
                    "active".equals(d.getString("status")),
                    live != null && Boolean.TRUE.equals(live.getBoolean("active"))));
        }
        creatorCache = List.copyOf(list);
    }

    public Collection<CreatorEntry> creators() {
        return creatorCache;
    }

    // ------------------------------------------------------------------ potwierdzenia

    public void setPending(UUID player, String creatorKey) {
        long ttl = plugin.config().confirmSeconds * 1000L;
        pending.put(player, new Pending(creatorKey, System.currentTimeMillis() + ttl));
    }

    public Optional<String> takePending(UUID player) {
        Pending p = pending.remove(player);
        if (p == null || p.expiresAt < System.currentTimeMillis()) return Optional.empty();
        return Optional.of(p.creatorKey);
    }

    public void clearPending(UUID player) {
        pending.remove(player);
    }

    // ------------------------------------------------------------------ głosowanie

    /** Sprawdzenia, które da się zrobić przed pokazaniem potwierdzenia. */
    public Outcome precheck(String voterName, String creatorInput) {
        String voterKey = PlayerTracker.key(voterName);
        String creatorKey = PlayerTracker.key(creatorInput);
        Document creator = plugin.db().creators.find(eq("_id", creatorKey)).first();
        if (creator == null) return Outcome.of(Result.NO_CREATOR);
        String creatorName = creator.getString("name");
        if (!"active".equals(creator.getString("status"))) return Outcome.of(Result.SUSPENDED, creatorName);
        if (creatorKey.equals(voterKey)) return Outcome.of(Result.SELF, creatorName);

        Document player = plugin.db().players.find(eq("_id", voterKey)).first();
        if (player != null) {
            if (Boolean.TRUE.equals(player.getBoolean("voteBlocked"))) return Outcome.of(Result.BLOCKED, creatorName);
            String votedFor = player.getString("votedFor");
            if (votedFor != null) {
                Document voted = plugin.db().creators.find(eq("_id", votedFor)).first();
                return Outcome.of(Result.ALREADY, voted != null ? voted.getString("name") : votedFor);
            }
        }
        long playtime = Docs.num(player, "playtime");
        long required = plugin.config().minPlaytimeMinutes * 60L;
        if (playtime < required) {
            long missing = (required - playtime + 59) / 60;
            return new Outcome(Result.PLAYTIME, creatorName, Math.max(1, missing));
        }
        return Outcome.of(Result.OK, creatorName);
    }

    /** Pełne sprawdzenie i zapis głosu. */
    public Outcome vote(Player voter, String creatorKey) {
        Outcome pre = precheck(voter.getUsername(), creatorKey);
        if (pre.result() != Result.OK) return pre;
        String creatorName = pre.creatorName();

        PluginConfig cfg = plugin.config();
        String voterKey = PlayerTracker.key(voter.getUsername());
        String salt = plugin.ipSalt();
        InetAddress address = voter.getRemoteAddress().getAddress();
        String ipHash = IpUtil.hashIp(salt, address);
        String subnetHash = IpUtil.hashSubnet(salt, address);
        List<String> flags = new ArrayList<>();

        // 1. Limit głosów na IP
        long fromIp = plugin.db().votes.countDocuments(eq("ipHash", ipHash));
        if (fromIp >= cfg.votesPerIp) return Outcome.of(Result.IP_LIMIT, creatorName);

        // 2. Limit na podsieć (opcjonalny); jeśli wyłączony, tylko oznaczamy głos
        long fromSubnet = plugin.db().votes.countDocuments(eq("subnetHash", subnetHash));
        if (fromSubnet > 0) {
            if (cfg.blockSubnet && fromSubnet >= cfg.votesPerIp) return Outcome.of(Result.IP_LIMIT, creatorName);
            flags.add("podsiec");
        }

        // 3. IP twórcy - porównujemy całą historię adresów głosującego z historią twórcy
        if (cfg.blockCreatorIps) {
            Document creatorPlayer = plugin.db().players.find(eq("_id", creatorKey)).first();
            Document voterPlayer = plugin.db().players.find(eq("_id", voterKey)).first();
            Set<String> creatorIps = new HashSet<>(stringList(creatorPlayer, "ipHashes"));
            Set<String> voterIps = new HashSet<>(stringList(voterPlayer, "ipHashes"));
            voterIps.add(ipHash);
            for (String ip : voterIps) {
                if (creatorIps.contains(ip)) return Outcome.of(Result.CREATOR_IP, creatorName);
            }
        }

        // 4. VPN
        if (cfg.vpnEnabled) {
            Optional<Boolean> proxy = vpn.isProxy(address.getHostAddress(), cfg.proxycheckKey);
            if (proxy.isEmpty()) {
                if (!cfg.vpnAllowOnError) return Outcome.of(Result.ERROR, creatorName);
                flags.add("vpn-nieznany");
            } else if (proxy.get()) {
                return Outcome.of(Result.VPN, creatorName);
            }
        }

        // 5. Zapis. Unikalny indeks na "voter" pilnuje, żeby nie było dwóch głosów z konta.
        Date now = new Date();
        try {
            plugin.db().votes.insertOne(new Document("voter", voterKey)
                    .append("voterName", voter.getUsername())
                    .append("creator", creatorKey)
                    .append("ipHash", ipHash)
                    .append("subnetHash", subnetHash)
                    .append("flags", flags)
                    .append("createdAt", now));
        } catch (MongoWriteException e) {
            if (e.getError().getCategory() == ErrorCategory.DUPLICATE_KEY) return Outcome.of(Result.ALREADY, creatorName);
            throw e;
        }
        plugin.db().players.updateOne(eq("_id", voterKey),
                Updates.combine(Updates.set("votedFor", creatorKey), Updates.set("votedAt", now)));
        Document updated = plugin.db().creators.findOneAndUpdate(
                and(eq("_id", creatorKey)),
                Updates.combine(Updates.inc("votesTotal", 1), Updates.inc("votesAvailable", 1)),
                new FindOneAndUpdateOptions().returnDocument(ReturnDocument.AFTER));

        long total = Docs.num(updated, "votesTotal");
        plugin.db().event("vote", new Document("voter", voterKey)
                .append("voterName", voter.getUsername())
                .append("creator", creatorKey)
                .append("creatorName", creatorName)
                .append("votesTotal", total)
                .append("flags", flags));
        refreshCreators();
        return Outcome.of(Result.OK, creatorName);
    }

    // ------------------------------------------------------------------ łączenie konta

    public enum LinkResult { OK, BAD_CODE, PLAYER_LINKED, USER_LINKED }

    public record LinkOutcome(LinkResult result, String discordName) { }

    public LinkOutcome link(Player player, String code) {
        Document codeDoc = plugin.db().linkCodes.find(eq("_id", code.trim())).first();
        if (codeDoc == null) return new LinkOutcome(LinkResult.BAD_CODE, "");
        Date created = codeDoc.getDate("createdAt");
        if (created == null || created.getTime() < System.currentTimeMillis() - 300_000L) {
            return new LinkOutcome(LinkResult.BAD_CODE, "");
        }
        String userId = codeDoc.getString("userId");
        String key = PlayerTracker.key(player.getUsername());

        Document playerDoc = plugin.db().players.find(eq("_id", key)).first();
        if (playerDoc != null && playerDoc.getString("userId") != null) return new LinkOutcome(LinkResult.PLAYER_LINKED, "");
        Document user = plugin.db().users.find(eq("_id", userId)).first();
        if (user == null) return new LinkOutcome(LinkResult.BAD_CODE, "");
        if (user.getString("mc") != null) return new LinkOutcome(LinkResult.USER_LINKED, "");
        // Ktoś inny nie może mieć już tego nicku (zabezpieczenie przy ręcznych zmianach w bazie)
        if (plugin.db().users.countDocuments(eq("mc", key)) > 0) return new LinkOutcome(LinkResult.PLAYER_LINKED, "");

        plugin.db().users.updateOne(eq("_id", userId),
                Updates.combine(Updates.set("mc", key), Updates.set("mcName", player.getUsername()),
                        Updates.set("mcLinkedAt", new Date())));
        plugin.db().players.updateOne(eq("_id", key), Updates.combine(
                Updates.set("userId", userId), Updates.set("name", player.getUsername()),
                Updates.setOnInsert("playtime", 0L), Updates.setOnInsert("firstJoin", new Date())),
                new com.mongodb.client.model.UpdateOptions().upsert(true));
        plugin.db().linkCodes.deleteOne(eq("_id", codeDoc.getString("_id")));

        String discordName = user.getString("username");
        plugin.db().event("link", new Document("userId", userId)
                .append("username", discordName)
                .append("mc", key)
                .append("mcName", player.getUsername()));
        return new LinkOutcome(LinkResult.OK, discordName == null ? "Discord" : discordName);
    }

    // ------------------------------------------------------------------ pomocnicze

    static List<String> stringList(Document doc, String field) {
        if (doc == null) return List.of();
        List<String> list = doc.getList(field, String.class);
        return list == null ? List.of() : list;
    }

    /** Nazwy twórców do podpowiedzi. */
    public List<String> creatorNames(String prefix) {
        String p = prefix.toLowerCase(java.util.Locale.ROOT);
        List<String> out = new ArrayList<>();
        for (CreatorEntry c : creatorCache) {
            if (c.active() && c.key().startsWith(p)) out.add(c.name());
        }
        return out;
    }

    public List<Document> top(int limit) {
        List<Document> out = new ArrayList<>();
        plugin.db().creators.find(in("status", List.of("active")))
                .sort(Sorts.descending("votesTotal")).limit(limit).into(out);
        return out;
    }
}

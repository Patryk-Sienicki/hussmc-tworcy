package pl.tworcy.service;

import com.mongodb.client.model.Sorts;
import com.mongodb.client.model.Updates;
import org.bson.Document;
import org.bson.conversions.Bson;
import pl.tworcy.Tworcy;
import pl.tworcy.util.Docs;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;

import static com.mongodb.client.model.Filters.and;
import static com.mongodb.client.model.Filters.eq;
import static com.mongodb.client.model.Filters.ne;

/**
 * Operacje administracyjne z gry. Zwracają linie w MiniMessage.
 * Te same operacje są dostępne w panelu admina na stronie.
 */
public final class AdminService {

    private final Tworcy plugin;

    public AdminService(Tworcy plugin) {
        this.plugin = plugin;
    }

    private static String fmt(Date d) {
        return d == null ? "-" : new SimpleDateFormat("dd.MM.yyyy HH:mm").format(d);
    }

    private static String esc(String s) {
        return s == null ? "-" : s.replace("<", "\\<");
    }

    private Document creator(String nick) {
        return plugin.db().creators.find(eq("_id", PlayerTracker.key(nick))).first();
    }

    public List<String> info(String nick) {
        Document c = creator(nick);
        Document p = plugin.db().players.find(eq("_id", PlayerTracker.key(nick))).first();
        List<String> out = new ArrayList<>();
        if (c == null && p == null) {
            out.add("<red>Nie znaleziono gracza ani twórcy " + esc(nick) + ".");
            return out;
        }
        if (c != null) {
            Document live = c.get("live", Document.class);
            boolean isLive = live != null && Boolean.TRUE.equals(live.getBoolean("active"));
            out.add("<white><bold>Twórca " + esc(c.getString("name")) + "</bold> <gray>(" + c.getString("status") + ")"
                    + (isLive ? " <red><bold>● LIVE" : ""));
            out.add("<gray> Platforma: <white>" + esc(c.getString("platform")) + " <gray>| <aqua>" + esc(c.getString("url")));
            out.add("<gray> Głosy: łącznie <white>" + Docs.num(c, "votesTotal")
                    + "</white>, do wypłaty <green>" + Docs.num(c, "votesAvailable")
                    + "</green>, zarezerwowane <yellow>" + Docs.num(c, "votesReserved")
                    + "</yellow>, wypłacone <light_purple>" + Docs.num(c, "votesPaid"));
            out.add("<gray> Discord ID: <white>" + esc(c.getString("userId")) + " <gray>| od: <white>" + fmt(c.getDate("createdAt")));
            long flagged = plugin.db().votes.countDocuments(and(eq("creator", c.getString("_id")), ne("flags", List.of())));
            if (flagged > 0) out.add("<gold> Głosy z flagami (podsieć/VPN): <white>" + flagged);
        }
        if (p != null) {
            out.add("<white><bold>Gracz " + esc(p.getString("name")) + "</bold>");
            out.add("<gray> Czas gry: <white>" + Docs.num(p, "playtime") / 60 + " min <gray>| pierwsze wejście: <white>"
                    + fmt(p.getDate("firstJoin")));
            String votedFor = p.getString("votedFor");
            out.add("<gray> Głos: <white>" + (votedFor == null ? "brak" : esc(votedFor) + " (" + fmt(p.getDate("votedAt")) + ")")
                    + (Boolean.TRUE.equals(p.getBoolean("voteBlocked")) ? " <red>[blokada głosowania]" : ""));
            out.add("<gray> Konto na stronie: <white>" + (p.getString("userId") == null ? "niepołączone" : p.getString("userId"))
                    + " <gray>| znanych IP: <white>" + VoteService.stringList(p, "ipHashes").size());
        }
        return out;
    }

    public String setStatus(String actor, String nick, String status) {
        Document c = creator(nick);
        if (c == null) return "<red>Nie ma twórcy " + esc(nick) + ".";
        plugin.db().creators.updateOne(eq("_id", c.getString("_id")), Updates.set("status", status));
        plugin.db().audit(actor, "suspended".equals(status) ? "zawieszenie" : "odwieszenie", c.getString("name"), "");
        plugin.votes().refreshCreators();
        return "<green>Twórca " + esc(c.getString("name")) + " ma teraz status: " + status + ".";
    }

    public String remove(String actor, String nick) {
        Document c = creator(nick);
        if (c == null) return "<red>Nie ma twórcy " + esc(nick) + ".";
        if (c.get("openPayoutId") != null) return "<red>Twórca ma otwartą wypłatę. Zamknij ją najpierw na stronie.";
        plugin.db().creators.deleteOne(eq("_id", c.getString("_id")));
        plugin.db().audit(actor, "usuniecie-tworcy", c.getString("name"), "głosy: " + Docs.num(c, "votesTotal"));
        plugin.votes().refreshCreators();
        return "<green>Usunięto twórcę " + esc(c.getString("name")) + ". Oddane na niego głosy zostają w historii.";
    }

    public String reset(String actor, String nick) {
        Document c = creator(nick);
        if (c == null) return "<red>Nie ma twórcy " + esc(nick) + ".";
        if (c.get("openPayoutId") != null) return "<red>Twórca ma otwartą wypłatę. Zamknij ją najpierw na stronie.";
        plugin.db().creators.updateOne(eq("_id", c.getString("_id")), Updates.combine(
                Updates.set("votesTotal", 0), Updates.set("votesAvailable", 0),
                Updates.set("votesReserved", 0), Updates.set("votesPaid", 0), Updates.set("milestones", List.of())));
        plugin.db().audit(actor, "reset-statystyk", c.getString("name"),
                "było: łącznie " + Docs.num(c, "votesTotal") + ", do wypłaty " + Docs.num(c, "votesAvailable"));
        plugin.votes().refreshCreators();
        return "<green>Wyzerowano statystyki twórcy " + esc(c.getString("name")) + ".";
    }

    /** akcja: dodaj | usun | ustaw. Działa na głosach do wypłaty. */
    public String votes(String actor, String nick, String action, int amount) {
        Document c = creator(nick);
        if (c == null) return "<red>Nie ma twórcy " + esc(nick) + ".";
        if (amount < 0) return "<red>Ilość nie może być ujemna.";
        String id = c.getString("_id");
        Bson filter = eq("_id", id);
        switch (action) {
            case "dodaj" -> plugin.db().creators.updateOne(filter,
                    Updates.combine(Updates.inc("votesTotal", amount), Updates.inc("votesAvailable", amount)));
            case "usun" -> plugin.db().creators.updateOne(filter, List.of(new Document("$set", new Document()
                    .append("votesAvailable", maxZero("$votesAvailable", amount))
                    .append("votesTotal", maxZero("$votesTotal", amount)))));
            case "ustaw" -> plugin.db().creators.updateOne(filter, List.of(new Document("$set", new Document()
                    .append("votesAvailable", amount)
                    .append("votesTotal", new Document("$add", Arrays.asList(
                            new Document("$ifNull", Arrays.asList("$votesPaid", 0)),
                            new Document("$ifNull", Arrays.asList("$votesReserved", 0)),
                            amount))))));
            default -> {
                return "<red>Akcja musi być: dodaj, usun albo ustaw.";
            }
        }
        Document after = creator(nick);
        plugin.db().audit(actor, "glosy-" + action, c.getString("name"), String.valueOf(amount));
        plugin.votes().refreshCreators();
        return "<green>Gotowe. " + esc(c.getString("name")) + " ma teraz " + Docs.num(after, "votesAvailable")
                + " głosów do wypłaty (łącznie " + Docs.num(after, "votesTotal") + ").";
    }

    private static Document maxZero(String field, int minus) {
        return new Document("$max", Arrays.asList(0,
                new Document("$subtract", Arrays.asList(new Document("$ifNull", Arrays.asList(field, 0)), minus))));
    }

    public List<String> voteList(String nick, int page) {
        Document c = creator(nick);
        List<String> out = new ArrayList<>();
        if (c == null) {
            out.add("<red>Nie ma twórcy " + esc(nick) + ".");
            return out;
        }
        int perPage = 10;
        long total = plugin.db().votes.countDocuments(eq("creator", c.getString("_id")));
        out.add("<white><bold>Głosy na " + esc(c.getString("name")) + "</bold> <gray>(strona " + page + ", łącznie " + total + ")");
        for (Document v : plugin.db().votes.find(eq("creator", c.getString("_id")))
                .sort(Sorts.descending("createdAt")).skip((page - 1) * perPage).limit(perPage)) {
            List<String> flags = VoteService.stringList(v, "flags");
            out.add("<gray> " + fmt(v.getDate("createdAt")) + " <white>" + esc(v.getString("voterName"))
                    + (flags.isEmpty() ? "" : " <gold>[" + String.join(", ", flags) + "]"));
        }
        return out;
    }

    /** Unieważnia głos gracza. Gracz może zagłosować ponownie, chyba że block = true. */
    public String invalidate(String actor, String playerName, boolean block) {
        String key = PlayerTracker.key(playerName);
        Document vote = plugin.db().votes.findOneAndDelete(eq("voter", key));
        if (vote == null) return "<red>Gracz " + esc(playerName) + " nie oddał głosu.";
        String creatorKey = vote.getString("creator");
        plugin.db().creators.updateOne(eq("_id", creatorKey), List.of(new Document("$set", new Document()
                .append("votesTotal", maxZero("$votesTotal", 1))
                .append("votesAvailable", maxZero("$votesAvailable", 1)))));
        List<Bson> updates = new ArrayList<>();
        updates.add(Updates.unset("votedFor"));
        updates.add(Updates.unset("votedAt"));
        if (block) updates.add(Updates.set("voteBlocked", true));
        plugin.db().players.updateOne(eq("_id", key), Updates.combine(updates));
        plugin.db().audit(actor, "uniewaznienie-glosu", playerName, "twórca: " + creatorKey + (block ? ", z blokadą" : ""));
        plugin.votes().refreshCreators();
        return "<green>Unieważniono głos " + esc(playerName) + " na " + esc(creatorKey) + "."
                + (block ? " Gracz ma blokadę głosowania." : " Gracz może zagłosować ponownie.");
    }

    public String block(String actor, String playerName, boolean value) {
        String key = PlayerTracker.key(playerName);
        plugin.db().players.updateOne(eq("_id", key), Updates.set("voteBlocked", value),
                new com.mongodb.client.model.UpdateOptions().upsert(true));
        plugin.db().audit(actor, value ? "blokada-glosowania" : "odblokowanie-glosowania", playerName, "");
        return value ? "<green>Zablokowano głosowanie dla " + esc(playerName) + "."
                : "<green>Odblokowano głosowanie dla " + esc(playerName) + ".";
    }

    public String unlink(String actor, String playerName) {
        String key = PlayerTracker.key(playerName);
        Document p = plugin.db().players.find(eq("_id", key)).first();
        String userId = p == null ? null : p.getString("userId");
        if (userId == null) return "<red>Konto " + esc(playerName) + " nie jest połączone ze stroną.";
        if (plugin.db().creators.countDocuments(eq("_id", key)) > 0) {
            return "<red>To konto twórcy. Najpierw usuń twórcę (/admintworca usun).";
        }
        plugin.db().players.updateOne(eq("_id", key), Updates.unset("userId"));
        plugin.db().users.updateOne(eq("_id", userId),
                Updates.combine(Updates.unset("mc"), Updates.unset("mcName"), Updates.unset("mcLinkedAt")));
        plugin.db().audit(actor, "rozlaczenie-konta", playerName, "discord: " + userId);
        return "<green>Rozłączono konto " + esc(playerName) + " od strony.";
    }
}

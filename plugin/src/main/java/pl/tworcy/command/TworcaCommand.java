package pl.tworcy.command;

import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.proxy.Player;
import net.kyori.adventure.text.Component;
import org.bson.Document;
import pl.tworcy.Tworcy;
import pl.tworcy.config.Messages;
import pl.tworcy.service.PlayerTracker;
import pl.tworcy.service.VoteService;
import pl.tworcy.util.Docs;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;

import static com.mongodb.client.model.Filters.eq;
import static pl.tworcy.config.Messages.p;

/** /tworca <nick> | top | info <nick> | potwierdz | anuluj */
public final class TworcaCommand implements SimpleCommand {

    private final Tworcy plugin;

    public TworcaCommand(Tworcy plugin) {
        this.plugin = plugin;
    }

    @Override
    public void execute(Invocation invocation) {
        if (!(invocation.source() instanceof Player player)) {
            plugin.messages().send(invocation.source(), "tylko-gracz");
            return;
        }
        Messages msg = plugin.messages();
        if (plugin.tracker().onLoginServer(player)) {
            msg.send(player, "serwer-logowania");
            return;
        }
        String[] args = invocation.arguments();
        if (args.length == 0) {
            msg.send(player, "pomoc");
            plugin.async(() -> {
                Document doc = plugin.db().players.find(eq("_id", PlayerTracker.key(player.getUsername()))).first();
                String votedFor = doc == null ? null : doc.getString("votedFor");
                if (votedFor == null) msg.send(player, "pomoc-bez-glosu");
                else msg.send(player, "pomoc-glos", p("tworca", nameOf(votedFor)));
            });
            return;
        }
        switch (args[0].toLowerCase(Locale.ROOT)) {
            case "top" -> plugin.async(() -> top(player));
            case "info" -> {
                if (args.length < 2) msg.send(player, "pomoc");
                else plugin.async(() -> info(player, args[1]));
            }
            case "potwierdz" -> confirm(player);
            case "anuluj" -> {
                plugin.votes().clearPending(player.getUniqueId());
                msg.send(player, "anulowano");
            }
            default -> startVote(player, args[0]);
        }
    }

    private void startVote(Player player, String creator) {
        plugin.vote(() -> {
            VoteService.Outcome out = plugin.votes().precheck(player.getUsername(), creator);
            if (out.result() == VoteService.Result.OK) {
                plugin.votes().setPending(player.getUniqueId(), PlayerTracker.key(creator));
                plugin.messages().send(player, "potwierdzenie", p("tworca", out.creatorName()));
            } else {
                sendOutcome(player, out, creator);
            }
        });
    }

    private void confirm(Player player) {
        var pending = plugin.votes().takePending(player.getUniqueId());
        if (pending.isEmpty()) {
            plugin.messages().send(player, "brak-potwierdzenia");
            return;
        }
        plugin.vote(() -> sendOutcome(player, plugin.votes().vote(player, pending.get()), pending.get()));
    }

    private void sendOutcome(Player player, VoteService.Outcome out, String input) {
        Messages msg = plugin.messages();
        switch (out.result()) {
            case OK -> msg.send(player, "glos-oddany", p("tworca", out.creatorName()));
            case NO_CREATOR -> msg.send(player, "nie-ma-tworcy", p("nick", input));
            case SUSPENDED -> msg.send(player, "tworca-zawieszony");
            case SELF -> msg.send(player, "nie-na-siebie");
            case ALREADY -> msg.send(player, "juz-glosowales", p("tworca", out.creatorName()));
            case BLOCKED -> msg.send(player, "zablokowany");
            case PLAYTIME -> msg.send(player, "za-malo-czasu", p("brakuje", out.missingMinutes()));
            case IP_LIMIT -> msg.send(player, "ip-limit");
            case CREATOR_IP -> msg.send(player, "ip-tworcy");
            case VPN -> msg.send(player, "vpn");
            case ERROR -> msg.send(player, "blad");
        }
    }

    private void top(Player player) {
        List<Document> top = plugin.votes().top(10);
        Messages msg = plugin.messages();
        if (top.isEmpty()) {
            msg.send(player, "top-pusty");
            return;
        }
        msg.send(player, "top-naglowek");
        int i = 1;
        for (Document c : top) {
            msg.send(player, "top-linia", p("miejsce", i++), p("nick", c.getString("name")),
                    p("glosy", Docs.num(c, "votesTotal")), Messages.c("live", liveTag(c)));
        }
    }

    private void info(Player player, String nick) {
        Document c = plugin.db().creators.find(eq("_id", PlayerTracker.key(nick))).first();
        Messages msg = plugin.messages();
        if (c == null || !"active".equals(c.getString("status"))) {
            msg.send(player, "nie-ma-tworcy", p("nick", nick));
            return;
        }
        String platform = "youtube".equals(c.getString("platform")) ? "YouTube" : "TikTok";
        msg.send(player, "info", p("nick", c.getString("name")), p("platforma", platform),
                p("link", c.getString("url") == null ? "-" : c.getString("url")),
                p("glosy", Docs.num(c, "votesTotal")), Messages.c("live", liveTag(c)));
    }

    private Component liveTag(Document c) {
        Document live = c.get("live", Document.class);
        boolean isLive = live != null && Boolean.TRUE.equals(live.getBoolean("active"));
        return isLive ? plugin.messages().one("top-live") : Component.empty();
    }

    private String nameOf(String key) {
        for (VoteService.CreatorEntry e : plugin.votes().creators()) if (e.key().equals(key)) return e.name();
        return key;
    }

    @Override
    public CompletableFuture<List<String>> suggestAsync(Invocation invocation) {
        String[] args = invocation.arguments();
        List<String> out = new ArrayList<>();
        if (args.length <= 1) {
            String prefix = args.length == 0 ? "" : args[0].toLowerCase(Locale.ROOT);
            for (String s : List.of("top", "info")) if (s.startsWith(prefix)) out.add(s);
            out.addAll(plugin.votes().creatorNames(prefix));
        } else if (args.length == 2 && args[0].equalsIgnoreCase("info")) {
            out.addAll(plugin.votes().creatorNames(args[1]));
        }
        return CompletableFuture.completedFuture(out);
    }
}

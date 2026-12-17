package pl.tworcy.command;

import com.velocitypowered.api.command.CommandSource;
import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.proxy.Player;
import pl.tworcy.Tworcy;
import pl.tworcy.service.AdminService;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;

/** /admintworca - komendy administracji (uprawnienie tworcy.admin). */
public final class AdminCommand implements SimpleCommand {

    public static final String PERMISSION = "tworcy.admin";
    private static final List<String> SUBS = List.of("info", "glosy", "uniewaznij", "blokuj", "odblokuj",
            "zawies", "odwies", "reset", "usun", "rozlacz", "reload");

    private final Tworcy plugin;
    /** Potwierdzenia dla reset/usun: nadawca -> (akcja:nick, czas). */
    private final Map<String, String> confirmations = new ConcurrentHashMap<>();
    private final Map<String, Long> confirmationTimes = new ConcurrentHashMap<>();

    public AdminCommand(Tworcy plugin) {
        this.plugin = plugin;
    }

    @Override
    public boolean hasPermission(Invocation invocation) {
        return invocation.source().hasPermission(PERMISSION);
    }

    private void reply(CommandSource src, String line) {
        src.sendMessage(plugin.messages().parse("<prefix>" + line));
    }

    private void replyAll(CommandSource src, List<String> lines) {
        for (String l : lines) src.sendMessage(plugin.messages().parse(l));
    }

    private String actor(CommandSource src) {
        return src instanceof Player p ? p.getUsername() : "KONSOLA";
    }

    @Override
    public void execute(Invocation invocation) {
        CommandSource src = invocation.source();
        if (src instanceof Player p && plugin.tracker().onLoginServer(p)) {
            plugin.messages().send(src, "serwer-logowania");
            return;
        }
        String[] a = invocation.arguments();
        if (a.length == 0) {
            help(src);
            return;
        }
        String actor = actor(src);
        AdminService admin = plugin.admin();
        String sub = a[0].toLowerCase(Locale.ROOT);
        switch (sub) {
            case "info" -> {
                if (a.length < 2) { reply(src, "<gray>/admintworca info <nick>"); return; }
                plugin.async(() -> replyAll(src, admin.info(a[1])));
            }
            case "glosy" -> {
                if (a.length >= 3 && a[2].equalsIgnoreCase("lista")) {
                    int page = a.length >= 4 ? parse(a[3], 1) : 1;
                    plugin.async(() -> replyAll(src, admin.voteList(a[1], Math.max(1, page))));
                    return;
                }
                if (a.length < 4) {
                    reply(src, "<gray>/admintworca glosy <nick> <dodaj|usun|ustaw> <ilość>  <dark_gray>|</dark_gray>  /admintworca glosy <nick> lista [strona]");
                    return;
                }
                int amount = parse(a[3], -1);
                if (amount < 0) { reply(src, "<red>Podaj poprawną liczbę."); return; }
                plugin.vote(() -> reply(src, admin.votes(actor, a[1], a[2].toLowerCase(Locale.ROOT), amount)));
            }
            case "uniewaznij" -> {
                if (a.length < 2) { reply(src, "<gray>/admintworca uniewaznij <gracz> [blokuj]"); return; }
                boolean block = a.length >= 3 && a[2].equalsIgnoreCase("blokuj");
                plugin.vote(() -> reply(src, admin.invalidate(actor, a[1], block)));
            }
            case "blokuj", "odblokuj" -> {
                if (a.length < 2) { reply(src, "<gray>/admintworca " + sub + " <gracz>"); return; }
                plugin.vote(() -> reply(src, admin.block(actor, a[1], sub.equals("blokuj"))));
            }
            case "zawies", "odwies" -> {
                if (a.length < 2) { reply(src, "<gray>/admintworca " + sub + " <nick>"); return; }
                plugin.async(() -> reply(src, admin.setStatus(actor, a[1], sub.equals("zawies") ? "suspended" : "active")));
            }
            case "reset", "usun" -> {
                if (a.length < 2) { reply(src, "<gray>/admintworca " + sub + " <nick>"); return; }
                String key = sub + ":" + a[1].toLowerCase(Locale.ROOT);
                String who = actor + "|" + src.hashCode();
                Long time = confirmationTimes.get(who);
                if (key.equals(confirmations.get(who)) && time != null && System.currentTimeMillis() - time < 20_000) {
                    confirmations.remove(who);
                    confirmationTimes.remove(who);
                    plugin.vote(() -> reply(src, sub.equals("reset") ? admin.reset(actor, a[1]) : admin.remove(actor, a[1])));
                } else {
                    confirmations.put(who, key);
                    confirmationTimes.put(who, System.currentTimeMillis());
                    reply(src, "<gold>Na pewno? " + (sub.equals("reset")
                            ? "Wyzeruje to wszystkie statystyki twórcy."
                            : "Twórca zostanie usunięty z programu.")
                            + " Wpisz komendę jeszcze raz w ciągu 20 sekund, żeby potwierdzić.");
                }
            }
            case "rozlacz" -> {
                if (a.length < 2) { reply(src, "<gray>/admintworca rozlacz <gracz>"); return; }
                plugin.vote(() -> reply(src, admin.unlink(actor, a[1])));
            }
            case "reload" -> {
                plugin.reload();
                reply(src, "<green>Przeładowano config.yml i messages.yml.");
            }
            default -> help(src);
        }
    }

    private void help(CommandSource src) {
        replyAll(src, List.of(
                "<prefix><white><bold>Komendy admina</bold> <gray>(wypłaty i zgłoszenia obsługujesz na stronie)",
                "<gray> /admintworca info <nick> <dark_gray>-</dark_gray> dane twórcy lub gracza",
                "<gray> /admintworca glosy <nick> dodaj|usun|ustaw <ilość> <dark_gray>-</dark_gray> korekta głosów do wypłaty",
                "<gray> /admintworca glosy <nick> lista [strona] <dark_gray>-</dark_gray> kto głosował",
                "<gray> /admintworca uniewaznij <gracz> [blokuj] <dark_gray>-</dark_gray> kasuje głos gracza",
                "<gray> /admintworca blokuj|odblokuj <gracz> <dark_gray>-</dark_gray> blokada głosowania",
                "<gray> /admintworca zawies|odwies <nick> <dark_gray>-</dark_gray> wstrzymanie przyjmowania głosów",
                "<gray> /admintworca reset <nick> <dark_gray>-</dark_gray> zerowanie statystyk",
                "<gray> /admintworca usun <nick> <dark_gray>-</dark_gray> usunięcie twórcy",
                "<gray> /admintworca rozlacz <gracz> <dark_gray>-</dark_gray> rozłącza MC od konta na stronie",
                "<gray> /admintworca reload <dark_gray>-</dark_gray> przeładowanie configu"));
    }

    private static int parse(String s, int def) {
        try { return Integer.parseInt(s); } catch (NumberFormatException e) { return def; }
    }

    @Override
    public CompletableFuture<List<String>> suggestAsync(Invocation invocation) {
        String[] a = invocation.arguments();
        List<String> out = new ArrayList<>();
        if (a.length <= 1) {
            String prefix = a.length == 0 ? "" : a[0].toLowerCase(Locale.ROOT);
            for (String s : SUBS) if (s.startsWith(prefix)) out.add(s);
        } else if (a.length == 2) {
            String sub = a[0].toLowerCase(Locale.ROOT);
            if (List.of("info", "glosy", "zawies", "odwies", "reset", "usun").contains(sub)) {
                out.addAll(plugin.votes().creatorNames(a[1]));
            } else {
                String prefix = a[1].toLowerCase(Locale.ROOT);
                plugin.proxy().getAllPlayers().forEach(p -> {
                    if (p.getUsername().toLowerCase(Locale.ROOT).startsWith(prefix)) out.add(p.getUsername());
                });
            }
        } else if (a.length == 3 && a[0].equalsIgnoreCase("glosy")) {
            for (String s : List.of("dodaj", "usun", "ustaw", "lista")) if (s.startsWith(a[2].toLowerCase(Locale.ROOT))) out.add(s);
        } else if (a.length == 3 && a[0].equalsIgnoreCase("uniewaznij")) {
            out.add("blokuj");
        }
        return CompletableFuture.completedFuture(out);
    }
}

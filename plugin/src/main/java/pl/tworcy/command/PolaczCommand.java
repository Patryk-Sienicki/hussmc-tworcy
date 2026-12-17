package pl.tworcy.command;

import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.proxy.Player;
import pl.tworcy.Tworcy;
import pl.tworcy.service.VoteService;

import static pl.tworcy.config.Messages.p;

/** /tworcapolacz <kod> (alias /tworcadiscord) - łączy konto MC z kontem na stronie. */
public final class PolaczCommand implements SimpleCommand {

    private static final int MAX_ATTEMPTS = 5;
    private static final long WINDOW_MS = 10 * 60 * 1000L;

    private final Tworcy plugin;
    /** Ochrona przed zgadywaniem kodów: max 5 prób na 10 minut. */
    private final java.util.Map<java.util.UUID, long[]> attempts = new java.util.concurrent.ConcurrentHashMap<>();

    public PolaczCommand(Tworcy plugin) {
        this.plugin = plugin;
    }

    @Override
    public void execute(Invocation invocation) {
        if (!(invocation.source() instanceof Player player)) {
            plugin.messages().send(invocation.source(), "tylko-gracz");
            return;
        }
        if (plugin.tracker().onLoginServer(player)) {
            plugin.messages().send(player, "serwer-logowania");
            return;
        }
        String[] args = invocation.arguments();
        if (args.length != 1 || !args[0].matches("\\d{6}")) {
            plugin.messages().send(player, "polacz-uzycie");
            return;
        }
        long now = System.currentTimeMillis();
        long[] a = attempts.compute(player.getUniqueId(), (k, v) ->
                v == null || now - v[1] > WINDOW_MS ? new long[]{1, now} : new long[]{v[0] + 1, v[1]});
        if (a[0] > MAX_ATTEMPTS) {
            plugin.messages().send(player, "polacz-limit");
            return;
        }
        plugin.vote(() -> {
            VoteService.LinkOutcome out = plugin.votes().link(player, args[0]);
            switch (out.result()) {
                case OK -> plugin.messages().send(player, "polacz-ok", p("discord", out.discordName()));
                case BAD_CODE -> plugin.messages().send(player, "polacz-zly-kod");
                case PLAYER_LINKED -> plugin.messages().send(player, "polacz-juz-masz");
                case USER_LINKED -> plugin.messages().send(player, "polacz-konto-zajete");
            }
        });
    }
}

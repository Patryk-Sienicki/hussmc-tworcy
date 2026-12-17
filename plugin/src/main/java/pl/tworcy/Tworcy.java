package pl.tworcy;

import com.google.inject.Inject;
import com.velocitypowered.api.command.CommandManager;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.connection.DisconnectEvent;
import com.velocitypowered.api.event.player.ServerConnectedEvent;
import com.velocitypowered.api.event.proxy.ProxyInitializeEvent;
import com.velocitypowered.api.event.proxy.ProxyShutdownEvent;
import com.velocitypowered.api.plugin.Plugin;
import com.velocitypowered.api.plugin.annotation.DataDirectory;
import com.velocitypowered.api.proxy.ProxyServer;
import org.slf4j.Logger;
import pl.tworcy.command.AdminCommand;
import pl.tworcy.command.PolaczCommand;
import pl.tworcy.command.TworcaCommand;
import pl.tworcy.config.Messages;
import pl.tworcy.config.PluginConfig;
import pl.tworcy.config.YamlFile;
import pl.tworcy.db.Database;
import pl.tworcy.service.AdminService;
import pl.tworcy.service.PlayerTracker;
import pl.tworcy.service.VoteService;

import java.nio.file.Path;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

@Plugin(
        id = "hussmc-tworca",
        name = "HussMC-Tworca",
        version = "1.0.0",
        description = "Program twórców HussMC: głosy, łączenie kont, czas gry",
        authors = {"HussMC"}
)
public final class Tworcy {

    private final ProxyServer proxy;
    private final Logger logger;
    private final Path dataDir;

    private volatile PluginConfig config;
    private volatile Messages messages;
    private Database db;
    private String ipSalt;
    private PlayerTracker tracker;
    private VoteService votes;
    private AdminService admin;

    /** Jeden wątek na głosy i inne zapisy, które muszą iść po kolei. */
    private final ExecutorService voteExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "Tworcy-Glosy");
        t.setDaemon(true);
        return t;
    });
    /** Odczyty i lżejsze operacje. */
    private final ExecutorService asyncExecutor = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "Tworcy-Async");
        t.setDaemon(true);
        return t;
    });

    @Inject
    public Tworcy(ProxyServer proxy, Logger logger, @DataDirectory Path dataDir) {
        this.proxy = proxy;
        this.logger = logger;
        this.dataDir = dataDir;
    }

    @Subscribe
    public void onInit(ProxyInitializeEvent event) {
        try {
            loadFiles();
        } catch (Exception e) {
            logger.error("Nie udało się wczytać konfiguracji. Plugin nie wystartuje.", e);
            return;
        }
        try {
            db = new Database(config.mongoUri, config.mongoDatabase);
            db.ensureIndexes();
            ipSalt = db.ipSalt();
        } catch (Exception e) {
            logger.error("Nie udało się połączyć z MongoDB ({}). Plugin nie wystartuje.", config.mongoUri, e);
            return;
        }
        tracker = new PlayerTracker(this);
        votes = new VoteService(this);
        admin = new AdminService(this);
        votes.refreshCreators();

        CommandManager cm = proxy.getCommandManager();
        cm.register(cm.metaBuilder("tworca").plugin(this).build(), new TworcaCommand(this));
        cm.register(cm.metaBuilder("tworcapolacz").aliases("tworcadiscord").plugin(this).build(), new PolaczCommand(this));
        cm.register(cm.metaBuilder("admintworca").plugin(this).build(), new AdminCommand(this));

        proxy.getScheduler().buildTask(this, () -> asyncExecutor.execute(tracker::tick))
                .delay(PlayerTracker.TICK_SECONDS, TimeUnit.SECONDS)
                .repeat(PlayerTracker.TICK_SECONDS, TimeUnit.SECONDS)
                .schedule();
        // Twórców dodaje strona, więc odświeżamy listę co 30 sekund
        proxy.getScheduler().buildTask(this, () -> asyncExecutor.execute(this::safeRefresh))
                .delay(30, TimeUnit.SECONDS)
                .repeat(30, TimeUnit.SECONDS)
                .schedule();

        logger.info("Tworcy wystartowali. Twórców w bazie: {}", votes.creators().size());
    }

    private void safeRefresh() {
        try {
            votes.refreshCreators();
        } catch (Exception e) {
            logger.warn("Nie udało się odświeżyć listy twórców: {}", e.getMessage());
        }
    }

    private void loadFiles() throws Exception {
        PluginConfig cfg = new PluginConfig(YamlFile.load(dataDir, "config.yml"));
        Messages msg = new Messages(YamlFile.load(dataDir, "messages.yml"), cfg.website);
        this.config = cfg;
        this.messages = msg;
    }

    public void reload() {
        try {
            loadFiles();
        } catch (Exception e) {
            logger.error("Błąd przeładowania konfiguracji", e);
        }
    }

    @Subscribe
    public void onServerConnected(ServerConnectedEvent event) {
        if (db == null) return;
        if (config.isLoginServer(event.getServer().getServerInfo().getName())) return;
        asyncExecutor.execute(() -> {
            try {
                tracker.recordAuthenticated(event.getPlayer());
            } catch (Exception e) {
                logger.warn("Nie udało się zapisać danych gracza {}: {}", event.getPlayer().getUsername(), e.getMessage());
            }
        });
    }

    @Subscribe
    public void onDisconnect(DisconnectEvent event) {
        if (votes != null) votes.clearPending(event.getPlayer().getUniqueId());
    }

    @Subscribe
    public void onShutdown(ProxyShutdownEvent event) {
        voteExecutor.shutdown();
        asyncExecutor.shutdown();
        try {
            voteExecutor.awaitTermination(5, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        if (db != null) db.close();
    }

    // ---------------------------------------------------------------- wykonywanie zadań

    public void vote(Runnable task) {
        voteExecutor.execute(wrap(task));
    }

    public void async(Runnable task) {
        asyncExecutor.execute(wrap(task));
    }

    private Runnable wrap(Runnable task) {
        return () -> {
            try {
                task.run();
            } catch (Exception e) {
                logger.error("Błąd w zadaniu pluginu Tworcy", e);
            }
        };
    }

    // ---------------------------------------------------------------- gettery

    public ProxyServer proxy() { return proxy; }
    public Logger logger() { return logger; }
    public PluginConfig config() { return config; }
    public Messages messages() { return messages; }
    public Database db() { return db; }
    public String ipSalt() { return ipSalt; }
    public PlayerTracker tracker() { return tracker; }
    public VoteService votes() { return votes; }
    public AdminService admin() { return admin; }
}

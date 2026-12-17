package pl.tworcy.config;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/** Wczytana konfiguracja pluginu. */
public final class PluginConfig {

    public final String mongoUri;
    public final String mongoDatabase;
    public final Set<String> loginServers;

    public final int minPlaytimeMinutes;
    public final int votesPerIp;
    public final boolean blockCreatorIps;
    public final boolean blockSubnet;
    public final int confirmSeconds;
    public final boolean vpnEnabled;
    public final String proxycheckKey;
    public final boolean vpnAllowOnError;
    public final String website;

    public PluginConfig(YamlFile y) {
        mongoUri = y.getString("mongodb.uri", "mongodb://localhost:27017");
        mongoDatabase = y.getString("mongodb.baza", "tworcy");

        Set<String> servers = new HashSet<>();
        for (String s : y.getStringList("serwery-logowania")) servers.add(s.toLowerCase(Locale.ROOT));
        loginServers = Set.copyOf(servers);

        minPlaytimeMinutes = Math.max(0, y.getInt("glosowanie.minimalny-czas-gry-minuty", 30));
        votesPerIp = Math.max(1, y.getInt("glosowanie.limit-glosow-na-ip", 1));
        blockCreatorIps = y.getBoolean("glosowanie.blokuj-ip-tworcy", true);
        blockSubnet = y.getBoolean("glosowanie.blokuj-podsiec", false);
        confirmSeconds = Math.max(5, y.getInt("glosowanie.potwierdzenie-sekundy", 30));
        vpnEnabled = y.getBoolean("glosowanie.vpn.wlaczone", false);
        proxycheckKey = y.getString("glosowanie.vpn.klucz-proxycheck", "");
        vpnAllowOnError = y.getBoolean("glosowanie.vpn.przepusc-przy-bledzie", true);
        website = y.getString("strona", "https://tworca.hussmc.pl");
    }

    public boolean isLoginServer(String serverName) {
        return serverName != null && loginServers.contains(serverName.toLowerCase(Locale.ROOT));
    }
}

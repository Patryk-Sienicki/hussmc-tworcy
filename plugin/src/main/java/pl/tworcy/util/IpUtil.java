package pl.tworcy.util;

import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HexFormat;

/** Hashowanie adresów IP. Baza nigdy nie przechowuje jawnych adresów. */
public final class IpUtil {

    private IpUtil() {
    }

    public static String hash(String salt, String value) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update(salt.getBytes(StandardCharsets.UTF_8));
            md.update((byte) ':');
            md.update(value.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(md.digest()).substring(0, 32);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    public static String hashIp(String salt, InetAddress address) {
        return hash(salt, address.getHostAddress());
    }

    /** Hash podsieci: /24 dla IPv4, /48 dla IPv6. */
    public static String hashSubnet(String salt, InetAddress address) {
        byte[] raw = address.getAddress();
        int keep = raw.length == 4 ? 3 : 6;
        byte[] prefix = Arrays.copyOf(raw, keep);
        return hash(salt, "net:" + HexFormat.of().formatHex(prefix));
    }
}

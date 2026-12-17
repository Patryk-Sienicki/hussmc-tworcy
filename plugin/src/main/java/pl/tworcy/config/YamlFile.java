package pl.tworcy.config;

import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;

import java.io.IOException;
import java.io.InputStream;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * Prosty odczyt YAML z wartościami domyślnymi z pliku w jarze.
 * Jeśli klucza brakuje w pliku użytkownika, brana jest wartość z domyślnego pliku.
 */
public final class YamlFile {

    private final Map<String, Object> data;
    private final Map<String, Object> defaults;

    private YamlFile(Map<String, Object> data, Map<String, Object> defaults) {
        this.data = data;
        this.defaults = defaults;
    }

    public static YamlFile load(Path dataDir, String name) throws IOException {
        Files.createDirectories(dataDir);
        Path file = dataDir.resolve(name);
        if (Files.notExists(file)) {
            try (InputStream in = YamlFile.class.getResourceAsStream("/" + name)) {
                if (in == null) throw new IOException("Brak domyślnego pliku " + name + " w jarze");
                Files.copy(in, file);
            }
        }
        Map<String, Object> defaults;
        try (InputStream in = YamlFile.class.getResourceAsStream("/" + name)) {
            defaults = in == null ? Map.of() : parse(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        Map<String, Object> data;
        try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            data = parse(reader);
        }
        return new YamlFile(data, defaults);
    }

    public static YamlFile ofString(String yaml) {
        return new YamlFile(parse(yaml), Map.of());
    }

    private static Map<String, Object> parse(Object source) {
        Yaml yaml = new Yaml(new SafeConstructor(new LoaderOptions()));
        Object loaded = source instanceof Reader r ? yaml.load(r) : yaml.load((String) source);
        if (loaded instanceof Map<?, ?> map) {
            @SuppressWarnings("unchecked")
            Map<String, Object> cast = (Map<String, Object>) map;
            return cast;
        }
        return Map.of();
    }

    public Object get(String path) {
        Object v = find(data, path);
        return v != null ? v : find(defaults, path);
    }

    private static Object find(Map<String, Object> root, String path) {
        Object current = root;
        for (String part : path.split("\\.")) {
            if (!(current instanceof Map<?, ?> map)) return null;
            current = map.get(part);
            if (current == null) return null;
        }
        return current;
    }

    public String getString(String path, String def) {
        Object v = get(path);
        return v == null ? def : String.valueOf(v);
    }

    public int getInt(String path, int def) {
        Object v = get(path);
        if (v instanceof Number n) return n.intValue();
        try {
            return v == null ? def : Integer.parseInt(String.valueOf(v).trim());
        } catch (NumberFormatException e) {
            return def;
        }
    }

    public double getDouble(String path, double def) {
        Object v = get(path);
        if (v instanceof Number n) return n.doubleValue();
        try {
            return v == null ? def : Double.parseDouble(String.valueOf(v).trim().replace(',', '.'));
        } catch (NumberFormatException e) {
            return def;
        }
    }

    public boolean getBoolean(String path, boolean def) {
        Object v = get(path);
        if (v instanceof Boolean b) return b;
        return v == null ? def : Boolean.parseBoolean(String.valueOf(v));
    }

    public List<String> getStringList(String path) {
        Object v = get(path);
        if (!(v instanceof List<?> list)) return Collections.emptyList();
        List<String> out = new ArrayList<>();
        for (Object o : list) if (o != null) out.add(String.valueOf(o));
        return out;
    }

    public List<Map<String, Object>> getMapList(String path) {
        Object v = get(path);
        if (!(v instanceof List<?> list)) return Collections.emptyList();
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object o : list) {
            if (o instanceof Map<?, ?> m) {
                @SuppressWarnings("unchecked")
                Map<String, Object> cast = (Map<String, Object>) m;
                out.add(cast);
            }
        }
        return out;
    }
}

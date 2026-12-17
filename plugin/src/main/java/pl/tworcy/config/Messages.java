package pl.tworcy.config;

import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import net.kyori.adventure.text.minimessage.tag.resolver.TagResolver;

import java.util.ArrayList;
import java.util.List;

/** Wiadomości z messages.yml w formacie MiniMessage. */
public final class Messages {

    private static final MiniMessage MM = MiniMessage.miniMessage();
    private final YamlFile file;
    private final String website;

    public Messages(YamlFile file, String website) {
        this.file = file;
        this.website = website;
    }

    /** Placeholder z tekstem, który nie jest parsowany (bezpieczny dla nicków itp.). */
    public static TagResolver p(String key, Object value) {
        return Placeholder.unparsed(key, String.valueOf(value));
    }

    /** Placeholder z gotowym komponentem. */
    public static TagResolver c(String key, Component value) {
        return Placeholder.component(key, value);
    }

    public Component parse(String raw, TagResolver... resolvers) {
        TagResolver all = TagResolver.builder()
                .resolver(Placeholder.parsed("prefix", file.getString("prefix", "")))
                .resolver(Placeholder.unparsed("strona", website))
                .resolvers(resolvers)
                .build();
        return MM.deserialize(raw, all);
    }

    public List<Component> get(String key, TagResolver... resolvers) {
        Object raw = file.get(key);
        List<String> lines = new ArrayList<>();
        if (raw instanceof List<?> list) {
            for (Object o : list) lines.add(String.valueOf(o));
        } else if (raw != null) {
            lines.add(String.valueOf(raw));
        } else {
            lines.add("<red>[brak wiadomości: " + key + "]");
        }
        List<Component> out = new ArrayList<>(lines.size());
        for (String line : lines) out.add(parse(line, resolvers));
        return out;
    }

    public Component one(String key, TagResolver... resolvers) {
        return Component.join(net.kyori.adventure.text.JoinConfiguration.newlines(), get(key, resolvers));
    }

    public void send(Audience audience, String key, TagResolver... resolvers) {
        for (Component line : get(key, resolvers)) audience.sendMessage(line);
    }
}

package pl.tworcy.db;

import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoClients;
import com.mongodb.client.MongoCollection;
import com.mongodb.client.MongoDatabase;
import com.mongodb.client.model.FindOneAndUpdateOptions;
import com.mongodb.client.model.IndexOptions;
import com.mongodb.client.model.Indexes;
import com.mongodb.client.model.ReturnDocument;
import com.mongodb.client.model.Updates;
import org.bson.Document;

import java.security.SecureRandom;
import java.util.Date;
import java.util.HexFormat;

import static com.mongodb.client.model.Filters.eq;

/**
 * Połączenie z MongoDB. Schemat jest wspólny ze stroną tworca.hussmc.pl
 * (opis w README, sekcja "Baza danych").
 */
public final class Database implements AutoCloseable {

    private final MongoClient client;
    private final MongoDatabase db;

    public final MongoCollection<Document> players;
    public final MongoCollection<Document> users;
    public final MongoCollection<Document> creators;
    public final MongoCollection<Document> votes;
    public final MongoCollection<Document> linkCodes;
    public final MongoCollection<Document> events;
    public final MongoCollection<Document> audit;
    public final MongoCollection<Document> meta;
    public final MongoCollection<Document> payouts;

    public Database(String uri, String database) {
        this.client = MongoClients.create(uri);
        this.db = client.getDatabase(database);
        players = db.getCollection("players");
        users = db.getCollection("users");
        creators = db.getCollection("creators");
        votes = db.getCollection("votes");
        linkCodes = db.getCollection("link_codes");
        events = db.getCollection("events");
        audit = db.getCollection("audit");
        meta = db.getCollection("meta");
        payouts = db.getCollection("payouts");
    }

    public void ensureIndexes() {
        db.runCommand(new Document("ping", 1));
        votes.createIndex(Indexes.ascending("voter"), new IndexOptions().unique(true));
        votes.createIndex(Indexes.ascending("ipHash"));
        votes.createIndex(Indexes.ascending("subnetHash"));
        votes.createIndex(Indexes.compoundIndex(Indexes.ascending("creator"), Indexes.descending("createdAt")));
        players.createIndex(Indexes.ascending("userId"), new IndexOptions().sparse(true));
        creators.createIndex(Indexes.descending("votesTotal"));
        events.createIndex(Indexes.ascending("processed", "createdAt"));
        // Kody łączenia wygasają same po 5 minutach
        linkCodes.createIndex(Indexes.ascending("createdAt"),
                new IndexOptions().expireAfter(300L, java.util.concurrent.TimeUnit.SECONDS));
    }

    /** Sól do hashowania IP, generowana raz i trzymana w bazie (wspólna dla wszystkich instancji). */
    public String ipSalt() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        String candidate = HexFormat.of().formatHex(bytes);
        Document doc = meta.findOneAndUpdate(eq("_id", "ipSalt"),
                Updates.setOnInsert("value", candidate),
                new FindOneAndUpdateOptions().upsert(true).returnDocument(ReturnDocument.AFTER));
        return doc.getString("value");
    }

    /** Zdarzenie dla strony (webhooki, alerty). Strona przetwarza je i oznacza jako przetworzone. */
    public void event(String type, Document data) {
        events.insertOne(new Document("type", type)
                .append("data", data)
                .append("processed", false)
                .append("createdAt", new Date()));
    }

    public void audit(String actor, String action, String target, String details) {
        Document data = new Document("actor", actor)
                .append("source", "game")
                .append("action", action)
                .append("target", target)
                .append("details", details)
                .append("createdAt", new Date());
        audit.insertOne(new Document(data));
        event("admin", data);
    }

    @Override
    public void close() {
        client.close();
    }
}

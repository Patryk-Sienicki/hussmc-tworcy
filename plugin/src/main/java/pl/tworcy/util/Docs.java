package pl.tworcy.util;

import org.bson.Document;

/** Bezpieczny odczyt liczb z dokumentów (strona w Node.js może zapisać int albo double). */
public final class Docs {

    private Docs() {
    }

    public static long num(Document doc, String field) {
        if (doc == null) return 0;
        Object v = doc.get(field);
        return v instanceof Number n ? n.longValue() : 0;
    }
}

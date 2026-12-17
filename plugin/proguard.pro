# ============================================================
#  ProGuard - obfuskacja pluginu HussMC-Tworca
#  Obfuskujemy TYLKO własny kod (pl.tworcy.**, poza pl.tworcy.lib.**).
#  Biblioteki (MongoDB, BSON, SnakeYAML) zostają nietknięte, bo
#  korzystają z refleksji / ServiceLoadera i ich nazwy muszą zostać.
# ============================================================

# Tylko zmieniamy nazwy - bez usuwania i optymalizacji (bezpieczniej dla
# bibliotek ładowanych refleksją i dla event-handlerów Velocity).
-dontshrink
-dontoptimize

# Velocity czyta adnotacje (@Plugin, @Subscribe, @Inject, @DataDirectory)
# oraz generyki (kodeki BSON) - te atrybuty muszą zostać.
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions,LineNumberTable,SourceFile

# Nie przerywaj builda przez opcjonalne zależności MongoDB (snappy, aws, reactive, itp.)
-dontwarn **
-dontnote **

# --- Klasa główna pluginu ---
# Nazwa MUSI zostać - velocity-plugin.json wskazuje na pl.tworcy.Tworcy.
# Zostawiamy całą klasę (zawiera wszystkie @Subscribe i konstruktor @Inject).
-keep public class pl.tworcy.Tworcy {
    public <init>(...);
    *;
}

# --- Biblioteki (zrelokowane do pl.tworcy.lib.**) - bez zmian ---
-keep class pl.tworcy.lib.** { *; }
-keepnames class pl.tworcy.lib.** { *; }

# --- Enumy w naszym kodzie (values()/valueOf używane przez kod i switch) ---
-keepclassmembers enum pl.tworcy.** {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}

# Spłaszcz pakiety własnego kodu (dodatkowe utrudnienie dla czytania)
-repackageclasses 'pl.tworcy.o'
-flattenpackagehierarchy

# Mniej czytelne nazwy
-overloadaggressively
-useuniqueclassmembernames

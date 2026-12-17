import com.github.jengelman.gradle.plugins.shadow.tasks.ShadowJar
import proguard.gradle.ProGuardTask

buildscript {
    repositories { mavenCentral() }
    dependencies { classpath("com.guardsquare:proguard-gradle:7.6.1") }
}

plugins {
    java
    id("com.gradleup.shadow") version "8.3.9"
}

group = "pl.tworcy"
version = "1.0.0"

repositories {
    mavenCentral()
    maven("https://repo.papermc.io/repository/maven-public/")
}

dependencies {
    compileOnly("com.velocitypowered:velocity-api:3.4.0")
    annotationProcessor("com.velocitypowered:velocity-api:3.4.0")

    implementation("org.mongodb:mongodb-driver-sync:5.17.0")
    implementation("org.yaml:snakeyaml:2.4")

    testImplementation("org.junit.jupiter:junit-jupiter:5.11.4")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    testImplementation("com.velocitypowered:velocity-api:3.4.0")
}

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(21))
}

tasks.withType<JavaCompile> {
    options.encoding = "UTF-8"
    options.release.set(17)
}

tasks.test {
    useJUnitPlatform()
    // Testy wymagają MongoDB na 127.0.0.1:27017 - uruchamiaj: gradle test -Pmongo
    onlyIf { project.hasProperty("mongo") }
}

// shadowJar tworzy nieobfuskowany "gruby" jar (wejście dla ProGuarda)
tasks.shadowJar {
    archiveClassifier.set("all")
    // Velocity dostarcza slf4j, gson, guava i adventure
    dependencies {
        exclude(dependency("org.slf4j:.*"))
    }
    relocate("org.yaml.snakeyaml", "pl.tworcy.lib.snakeyaml")
    relocate("com.mongodb", "pl.tworcy.lib.mongodb")
    relocate("org.bson", "pl.tworcy.lib.bson")
    mergeServiceFiles()
}

// ProGuard: obfuskacja własnego kodu pl.tworcy.** (biblioteki zostają nietknięte)
val obfuscate = tasks.register<ProGuardTask>("proguard") {
    dependsOn(tasks.shadowJar)
    val input = tasks.shadowJar.flatMap { (it as ShadowJar).archiveFile }
    val output = layout.buildDirectory.file("libs/HussMC-Tworca.jar")

    injars(input)
    outjars(output)

    // Biblioteki systemowe (JDK 21) i zależności compileOnly (velocity-api + tranzytywne)
    val javaHome = System.getProperty("java.home")
    libraryjars(
        mapOf("jarfilter" to "!**.jar", "filter" to "!module-info.class"),
        "$javaHome/jmods"
    )
    libraryjars(configurations.compileClasspath.get().files)

    configuration("proguard.pro")

    doLast {
        logger.lifecycle("ProGuard: zapisano ${output.get().asFile}")
    }
}

tasks.build {
    dependsOn(obfuscate)
}

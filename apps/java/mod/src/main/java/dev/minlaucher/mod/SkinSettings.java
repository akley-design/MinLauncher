package dev.minlaucher.mod;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

/**
 * The skin the launcher saved for the local player.
 *
 * <p>The launcher writes a small document next to the game:
 *
 * <pre>{@code
 * { "file": "minlauncher-skin.png", "model": "default", "enabled": true }
 * }</pre>
 *
 * <p>The document is read by the mod, and a value that makes no sense is
 * replaced by the default: the game must start whatever the file says.
 */
public final class SkinSettings {

    /** The name of the document, in the directory of the game. */
    public static final String FILE_NAME = "minlauncher-skin.json";

    /** The icon the launcher writes when the document names none. */
    public static final String DEFAULT_FILE = "minlauncher-skin.png";

    /** The model of the wide arms. */
    public static final String WIDE = "default";

    /** The model of the slim arms. */
    public static final String SLIM = "slim";

    private final String file;
    private final String model;
    private final boolean enabled;

    private SkinSettings(String file, String model, boolean enabled) {
        this.file = file;
        this.model = model;
        this.enabled = enabled;
    }

    /**
     * The file of the skin, relative to the directory of the game.
     *
     * @return the file
     */
    public String file() {
        return file;
    }

    /**
     * The model the skin is drawn with.
     *
     * @return {@link #SLIM} or {@link #WIDE}
     */
    public String model() {
        return model;
    }

    /**
     * Whether the skin is applied at all.
     *
     * @return whether the skin is on
     */
    public boolean enabled() {
        return enabled;
    }

    /**
     * Read the document the launcher wrote.
     *
     * @param text the document
     * @return the settings, or {@code null} when the document is not an object
     */
    public static SkinSettings parse(String text) {
        JsonObject object;
        try {
            object = JsonParser.parseString(text).getAsJsonObject();
        } catch (RuntimeException broken) {
            return null;
        }

        String file = DEFAULT_FILE;
        if (object.has("file") && object.get("file").isJsonPrimitive()) {
            String candidate = object.get("file").getAsString();
            if (isPlainPng(candidate)) {
                file = candidate;
            }
        }

        String model = WIDE;
        if (object.has("model") && object.get("model").isJsonPrimitive()) {
            String candidate = object.get("model").getAsString();
            if (SLIM.equalsIgnoreCase(candidate)) {
                model = SLIM;
            }
        }

        boolean enabled = true;
        if (object.has("enabled") && object.get("enabled").isJsonPrimitive()) {
            try {
                enabled = object.get("enabled").getAsBoolean();
            } catch (RuntimeException broken) {
                enabled = true;
            }
        }

        return new SkinSettings(file, model, enabled);
    }

    /**
     * Whether a name is a plain PNG file name that stays in its folder.
     *
     * @param name the name from the document
     * @return whether the name is safe
     */
    public static boolean isPlainPng(String name) {
        if (name == null || name.isEmpty() || name.length() > 120) {
            return false;
        }
        if (!name.toLowerCase(java.util.Locale.ROOT).endsWith(".png")) {
            return false;
        }
        return name.indexOf('/') < 0
                && name.indexOf('\\') < 0
                && !name.contains("..")
                && !name.startsWith(".");
    }
}

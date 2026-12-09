package dev.minlaucher.mod;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.concurrent.atomic.AtomicLong;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.AbstractClientPlayerEntity;
import net.minecraft.client.texture.NativeImage;
import net.minecraft.client.texture.NativeImageBackedTexture;
import net.minecraft.client.util.SkinTextures;
import net.minecraft.util.Identifier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The skin of the local player, taken from the file the launcher wrote.
 *
 * <p>Only the local player is changed: the texture is returned from
 * {@code getSkinTextures} for the entity that is the player of this
 * client, and every other player keeps the skin the game gave them.
 *
 * <p>The file is checked at most twice a second, so a skin that the
 * player saves while the game is running appears without a restart. A
 * file that cannot be read is not an error of the game: the vanilla skin
 * stays.
 */
public final class LocalSkin {

    /** The identifier the local skin is registered under. */
    private static final Identifier TEXTURE = Identifier.of("minlaucher", "local_skin");

    /** The log of the mod. */
    private static final Logger LOGGER = LoggerFactory.getLogger(LocalSkin.class);

    /** How often the files are looked at again. */
    private static final long REFRESH_MS = 500;

    /** The last time the files were checked. */
    private static final AtomicLong LAST_CHECKED = new AtomicLong();

    /** The skin to hand to the renderer, or {@code null} for the vanilla one. */
    private static volatile SkinTextures current;

    /** The settings read the last time. */
    private static volatile SkinSettings settings;

    /** The stamp of the settings file the settings came from. */
    private static volatile long settingsStamp = Long.MIN_VALUE;

    /** The stamp of the image that is registered now. */
    private static volatile long imageStamp = Long.MIN_VALUE;

    /** Whether the texture is registered and has to be replaced. */
    private static volatile boolean registered;

    private LocalSkin() {
    }

    /**
     * The skin of a player, when the player is the local one.
     *
     * @param player the player the game asks about
     * @return the local skin, or {@code null} to keep the skin of the game
     */
    public static SkinTextures forPlayer(AbstractClientPlayerEntity player) {
        MinecraftClient client = MinecraftClient.getInstance();
        if (client.player != player) {
            return null;
        }

        long now = System.currentTimeMillis();
        long last = LAST_CHECKED.get();
        if (now - last < REFRESH_MS) {
            return current;
        }
        LAST_CHECKED.set(now);

        try {
            refresh(client);
        } catch (IOException | RuntimeException failure) {
            current = null;
            LOGGER.warn("the local skin could not be read: {}", failure.toString());
        }
        return current;
    }

    private static void refresh(MinecraftClient client) throws IOException {
        Path root = Paths.get(".").toAbsolutePath().normalize();
        Path document = root.resolve(SkinSettings.FILE_NAME);

        if (!Files.isRegularFile(document)) {
            settings = null;
            settingsStamp = Long.MIN_VALUE;
            current = null;
            return;
        }

        long stamp = Files.getLastModifiedTime(document).toMillis();
        if (stamp != settingsStamp) {
            settingsStamp = stamp;
            settings = SkinSettings.parse(Files.readString(document, StandardCharsets.UTF_8));
        }

        SkinSettings config = settings;
        if (config == null || !config.enabled()) {
            current = null;
            return;
        }

        Path image = root.resolve(config.file()).normalize();
        if (!image.startsWith(root) || !Files.isRegularFile(image)) {
            current = null;
            return;
        }

        long imageStampNow = Files.getLastModifiedTime(image).toMillis();
        if (imageStampNow != imageStamp) {
            try (InputStream input = Files.newInputStream(image)) {
                NativeImage nativeImage = NativeImage.read(input);
                if (nativeImage.getWidth() != 64 || nativeImage.getHeight() != 64) {
                    nativeImage.close();
                    current = null;
                    return;
                }
                if (registered) {
                    client.getTextureManager().destroyTexture(TEXTURE);
                }
                client.getTextureManager()
                        .registerTexture(TEXTURE, new NativeImageBackedTexture(nativeImage));
                registered = true;
                imageStamp = imageStampNow;
            }
        }

        SkinTextures.Model model = SkinSettings.SLIM.equals(config.model())
                ? SkinTextures.Model.SLIM
                : SkinTextures.Model.WIDE;
        current = new SkinTextures(TEXTURE, null, null, null, model, true);
    }
}

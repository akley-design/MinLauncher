package dev.minlaucher.mod;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** The document the launcher writes for the skin of the local player. */
class SkinSettingsTest {

    @Test
    void readsTheDocumentOfTheLauncher() {
        SkinSettings settings = SkinSettings.parse(
                "{\"file\":\"minlauncher-skin.png\",\"model\":\"slim\",\"enabled\":true}");

        assertEquals("minlauncher-skin.png", settings.file());
        assertEquals(SkinSettings.SLIM, settings.model());
        assertTrue(settings.enabled());
    }

    @Test
    void keepsTheDefaultsWhenTheDocumentSaysNothing() {
        SkinSettings settings = SkinSettings.parse("{}");

        assertEquals(SkinSettings.DEFAULT_FILE, settings.file());
        assertEquals(SkinSettings.WIDE, settings.model());
        assertTrue(settings.enabled());
    }

    @Test
    void refusesAFileThatLeavesTheDirectory() {
        for (String name : new String[] {
                "../skin.png", "sub/skin.png", "C:\\\\skin.png", "skin.txt", ".hidden.png"
        }) {
            SkinSettings settings = SkinSettings.parse(
                    "{\"file\":\"" + name.replace("\\", "\\\\") + "\"}");
            assertEquals(SkinSettings.DEFAULT_FILE, settings.file(), name);
        }
    }

    @Test
    void aBrokenDocumentIsNoDocument() {
        assertNull(SkinSettings.parse("not json"));
        assertNull(SkinSettings.parse("[]"));
    }

    @Test
    void aDisabledSkinIsStillAParsedDocument() {
        SkinSettings settings = SkinSettings.parse("{\"enabled\":false}");

        assertFalse(settings.enabled());
    }
}

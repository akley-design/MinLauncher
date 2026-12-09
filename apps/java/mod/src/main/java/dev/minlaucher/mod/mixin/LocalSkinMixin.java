package dev.minlaucher.mod.mixin;

import dev.minlaucher.mod.LocalSkin;
import net.minecraft.client.network.AbstractClientPlayerEntity;
import net.minecraft.client.util.SkinTextures;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * The skin of the local player comes from the file of the launcher.
 *
 * <p>The mixin is on the end of the method that returns the skin: the mod
 * has the last word, and the game never learns that the texture is not
 * the one it fetched. A player other than the local one keeps the skin
 * the game gave them.
 */
@Mixin(AbstractClientPlayerEntity.class)
public abstract class LocalSkinMixin {

    /**
     * Replace the skin of the local player, when there is one to replace
     * it with.
     *
     * @param info the result of the game
     */
    @Inject(method = "getSkinTextures", at = @At("RETURN"), cancellable = true)
    private void minlaucher$applyLocalSkin(CallbackInfoReturnable<SkinTextures> info) {
        SkinTextures local = LocalSkin.forPlayer((AbstractClientPlayerEntity) (Object) this);
        if (local != null) {
            info.setReturnValue(local);
        }
    }
}

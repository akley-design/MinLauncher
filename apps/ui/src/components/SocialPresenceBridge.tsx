import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { Session } from "@supabase/supabase-js";

import { launcherAuth } from "../auth";
import { clearSocialPresence, setSocialPresence, syncSocialProfile } from "../lib/social";
import { useGameStore } from "../stores/game";

/** Keeps the signed-in player's social presence aligned with the game process. */
export function SocialPresenceBridge() {
  useEffect(() => {
    if (!launcherAuth || !isTauri()) return;
    let active = true;
    let profileUserId: string | null = null;
    let queue = Promise.resolve();

    const enqueuePresence = () => {
      const userId = profileUserId;
      if (!userId) return;
      queue = queue
        .then(async () => {
          if (!active || profileUserId !== userId) return;
          const game = useGameStore.getState().running;
          if (!game) {
            await clearSocialPresence(launcherAuth, userId);
            return;
          }
          await setSocialPresence(launcherAuth, {
            userId,
            instanceId: game.instance_id ?? null,
            instanceName: game.instance_name ?? null,
            gameVersion: game.version_id,
          });
        })
        .catch((error: unknown) => {
          console.warn("Не удалось обновить статус игрока", error);
        });
    };

    const reconcileSession = async (session: Session | null) => {
      const nextUserId = session?.user.id ?? null;
      if (profileUserId === nextUserId) return;
      const previousUserId = profileUserId;
      profileUserId = nextUserId;
      if (previousUserId) {
        queue = queue
          .then(() => clearSocialPresence(launcherAuth, previousUserId))
          .catch((error: unknown) =>
            console.warn("Не удалось очистить статус старого аккаунта", error),
          );
      }
      if (!nextUserId) return;
      try {
        const profile = await syncSocialProfile(launcherAuth);
        if (active && profile && profileUserId === nextUserId) enqueuePresence();
      } catch (error) {
        console.warn("Не удалось подготовить социальный профиль", error);
      }
    };

    const {
      data: { subscription },
    } = launcherAuth.auth.onAuthStateChange((_event, session) => {
      void reconcileSession(session);
    });
    const stopGameWatch = useGameStore.subscribe(() => enqueuePresence());
    const heartbeat = window.setInterval(enqueuePresence, 30_000);
    void launcherAuth.auth
      .getSession()
      .then(({ data, error }) => {
        if (error) throw error;
        if (active) void reconcileSession(data.session);
      })
      .catch((error: unknown) => {
        console.warn("Не удалось восстановить социальный статус", error);
      });

    return () => {
      active = false;
      stopGameWatch();
      window.clearInterval(heartbeat);
      subscription.unsubscribe();
    };
  }, []);

  return null;
}

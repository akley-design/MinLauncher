import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

export const PRESENCE_HEARTBEAT_MS = 30_000;
export const PRESENCE_STALE_AFTER_MS = 90_000;

export interface SocialProfile {
  user_id: string;
  username: string;
}

export interface SocialPresence {
  user_id: string;
  instance_id: string | null;
  instance_name: string | null;
  game_version: string;
  updated_at: string;
}

export interface SocialFriend {
  profile: SocialProfile;
  status: "pending" | "accepted" | "declined";
  outgoing: boolean;
  presence: SocialPresence | null;
}

export interface SocialInvite {
  id: string;
  from_id: string;
  from: SocialProfile;
  instance_id: string | null;
  instance_name: string;
  game_version: string;
  sent_at: string;
  expires_at: string;
}

export function isSocialPresenceFresh(presence: SocialPresence, now = Date.now()): boolean {
  const updatedAt = Date.parse(presence.updated_at);
  return Number.isFinite(updatedAt) && now - updatedAt < PRESENCE_STALE_AFTER_MS;
}

interface FriendshipRow {
  requester_id: string;
  addressee_id: string;
  status: SocialFriend["status"];
}

interface InviteRow {
  id: string;
  from_id: string;
  to_id: string;
  instance_id: string | null;
  instance_name: string;
  game_version: string;
  sent_at: string;
  expires_at: string;
}

type SocialClient = SupabaseClient;

function requireClient(client: SocialClient | null): SocialClient {
  if (!client) throw new Error("Социальные функции не настроены в этой сборке.");
  return client;
}

function fail(error: { code?: string; message: string }): never {
  if (error.code === "42P01" || error.code === "PGRST205") {
    throw new Error("Социальные функции ещё не включены на сервере. Обновите схему Supabase.");
  }
  throw new Error(error.message);
}

async function currentUser(client: SocialClient) {
  const { data, error } = await client.auth.getUser();
  if (error) throw new Error("Не удалось проверить вход в MinLauncher.");
  if (!data.user) throw new Error("Войдите в аккаунт MinLauncher, чтобы пользоваться друзьями.");
  return data.user;
}

/** Creates or refreshes the profile using the canonical registered nickname. */
export async function syncSocialProfile(
  client: SocialClient | null,
): Promise<SocialProfile | null> {
  const supabase = requireClient(client);
  const user = await currentUser(supabase);
  const { data: nicknameData, error: nicknameError } = await supabase.functions.invoke(
    "launcher-nickname",
    { body: { operation: "get_profile" } },
  );
  if (nicknameError) throw new Error("Не удалось получить ник MinLauncher.");
  const nickname = nicknameData?.profile?.nickname;
  if (typeof nickname !== "string" || !nickname) return null;

  const { data, error } = await supabase
    .from("minlauncher_social_profiles")
    .upsert({ user_id: user.id, username: nickname }, { onConflict: "user_id" })
    .select("user_id,username")
    .single();
  if (error) fail(error);
  return data as SocialProfile;
}

export async function searchSocialPlayers(
  client: SocialClient | null,
  rawQuery: string,
  selfId: string,
): Promise<SocialProfile[]> {
  const query = rawQuery.trim();
  if (!query) return [];
  if (!/^[A-Za-z0-9_]{1,16}$/.test(query)) return [];
  const supabase = requireClient(client);
  const { data, error } = await supabase
    .from("minlauncher_social_profiles")
    .select("user_id,username")
    .ilike("username", `${query}%`)
    .neq("user_id", selfId)
    .order("username")
    .limit(20);
  if (error) fail(error);
  return (data ?? []) as SocialProfile[];
}

export async function listSocialFriends(
  client: SocialClient | null,
  selfId: string,
): Promise<SocialFriend[]> {
  const supabase = requireClient(client);
  const { data: rows, error } = await supabase
    .from("minlauncher_friendships")
    .select("requester_id,addressee_id,status")
    .or(`requester_id.eq.${selfId},addressee_id.eq.${selfId}`);
  if (error) fail(error);
  const friendships = (rows ?? []) as FriendshipRow[];
  const otherIds = [
    ...new Set(
      friendships.map((row) => (row.requester_id === selfId ? row.addressee_id : row.requester_id)),
    ),
  ];
  if (otherIds.length === 0) return [];

  const [profilesResult, presenceResult] = await Promise.all([
    supabase.from("minlauncher_social_profiles").select("user_id,username").in("user_id", otherIds),
    supabase
      .from("minlauncher_presence")
      .select("user_id,instance_id,instance_name,game_version,updated_at")
      .in("user_id", otherIds),
  ]);
  if (profilesResult.error) fail(profilesResult.error);
  if (presenceResult.error) fail(presenceResult.error);
  const profiles = new Map(
    ((profilesResult.data ?? []) as SocialProfile[]).map((profile) => [profile.user_id, profile]),
  );
  const presences = new Map(
    ((presenceResult.data ?? []) as SocialPresence[]).map((presence) => [
      presence.user_id,
      presence,
    ]),
  );

  return friendships.flatMap((row) => {
    const outgoing = row.requester_id === selfId;
    const userId = outgoing ? row.addressee_id : row.requester_id;
    const profile = profiles.get(userId);
    if (!profile) return [];
    const presence = presences.get(userId) ?? null;
    return [
      {
        profile,
        status: row.status,
        outgoing,
        presence: presence && isSocialPresenceFresh(presence) ? presence : null,
      },
    ];
  });
}

export async function sendSocialFriendRequest(
  client: SocialClient | null,
  selfId: string,
  targetId: string,
): Promise<void> {
  const { error } = await requireClient(client)
    .from("minlauncher_friendships")
    .insert({ requester_id: selfId, addressee_id: targetId });
  if (error) fail(error);
}

export async function answerSocialFriendRequest(
  client: SocialClient | null,
  selfId: string,
  requesterId: string,
  status: "accepted" | "declined",
): Promise<void> {
  const { data, error } = await requireClient(client)
    .from("minlauncher_friendships")
    .update({ status })
    .eq("requester_id", requesterId)
    .eq("addressee_id", selfId)
    .eq("status", "pending")
    .select("requester_id");
  if (error) fail(error);
  if (!data?.length) throw new Error("Запрос уже обработан или больше не существует.");
}

export async function removeSocialFriend(
  client: SocialClient | null,
  selfId: string,
  otherId: string,
): Promise<void> {
  const supabase = requireClient(client);
  const { error } = await supabase
    .from("minlauncher_friendships")
    .delete()
    .or(
      `and(requester_id.eq.${selfId},addressee_id.eq.${otherId}),and(requester_id.eq.${otherId},addressee_id.eq.${selfId})`,
    );
  if (error) fail(error);
}

export async function listIncomingSocialInvites(
  client: SocialClient | null,
  selfId: string,
): Promise<SocialInvite[]> {
  const supabase = requireClient(client);
  const { data: rows, error } = await supabase
    .from("minlauncher_game_invites")
    .select("id,from_id,to_id,instance_id,instance_name,game_version,sent_at,expires_at")
    .eq("to_id", selfId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .order("sent_at", { ascending: false });
  if (error) fail(error);
  const invites = (rows ?? []) as InviteRow[];
  if (!invites.length) return [];
  const senderIds = [...new Set(invites.map((invite) => invite.from_id))];
  const { data: profiles, error: profilesError } = await supabase
    .from("minlauncher_social_profiles")
    .select("user_id,username")
    .in("user_id", senderIds);
  if (profilesError) fail(profilesError);
  const byId = new Map(
    ((profiles ?? []) as SocialProfile[]).map((profile) => [profile.user_id, profile]),
  );
  return invites.flatMap((invite) => {
    const from = byId.get(invite.from_id);
    return from ? [{ ...invite, from }] : [];
  });
}

export async function sendSocialGameInvite(
  client: SocialClient | null,
  input: {
    fromId: string;
    toId: string;
    instanceId: string | null;
    instanceName: string;
    gameVersion: string;
  },
): Promise<void> {
  const { error } = await requireClient(client).from("minlauncher_game_invites").insert({
    from_id: input.fromId,
    to_id: input.toId,
    instance_id: input.instanceId,
    instance_name: input.instanceName,
    game_version: input.gameVersion,
  });
  if (error) fail(error);
}

export async function answerSocialGameInvite(
  client: SocialClient | null,
  selfId: string,
  inviteId: string,
  status: "accepted" | "declined",
): Promise<void> {
  const { data, error } = await requireClient(client)
    .from("minlauncher_game_invites")
    .update({ status })
    .eq("id", inviteId)
    .eq("to_id", selfId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .select("id");
  if (error) fail(error);
  if (!data?.length) throw new Error("Приглашение истекло или уже обработано.");
}

export async function setSocialPresence(
  client: SocialClient | null,
  input: {
    userId: string;
    instanceId: string | null;
    instanceName: string | null;
    gameVersion: string;
  },
): Promise<void> {
  const { error } = await requireClient(client).from("minlauncher_presence").upsert(
    {
      user_id: input.userId,
      instance_id: input.instanceId,
      instance_name: input.instanceName,
      game_version: input.gameVersion,
    },
    { onConflict: "user_id" },
  );
  if (error) fail(error);
}

export async function clearSocialPresence(
  client: SocialClient | null,
  userId: string,
): Promise<void> {
  const { error } = await requireClient(client)
    .from("minlauncher_presence")
    .delete()
    .eq("user_id", userId);
  if (error) fail(error);
}

export function watchSocialChanges(client: SocialClient | null, onChange: () => void): () => void {
  const supabase = requireClient(client);
  let channel: RealtimeChannel = supabase.channel(`minlauncher-social-${crypto.randomUUID()}`);
  for (const table of [
    "minlauncher_friendships",
    "minlauncher_presence",
    "minlauncher_game_invites",
  ]) {
    channel = channel.on("postgres_changes", { event: "*", schema: "public", table }, onChange);
  }
  channel.subscribe();
  return () => {
    void supabase.removeChannel(channel).catch((error: unknown) => {
      console.warn("Не удалось закрыть канал обновлений друзей", error);
    });
  };
}

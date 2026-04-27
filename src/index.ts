const WEBHOOK_PATH = "/telegram/webhook";
const MAX_BODY_BYTES = 500_000;

type Env = {
  BOT_TOKEN?: string;
  WEBHOOK_SECRET?: string;
};

type ExecutionContextLike = {
  waitUntil(promise: Promise<unknown>): void;
};

type TelegramUpdate = {
  message?: {
    chat?: {
      id?: number | string;
    };
    text?: string;
  };
};

type TrackUrlParts = {
  canonicalUrl: string;
  albumId?: string;
  trackId: string;
};

type TrackInfo = {
  title: string;
  artist: string;
  duration: string;
  sourceUrl: string;
};

type HandlerTrack = {
  title?: string;
  durationMs?: number;
  duration?: number;
  artists?: Array<{ name?: string }>;
};

type TelegramApiResponse = {
  ok?: boolean;
  description?: string;
  result?: {
    username?: string;
    url?: string;
    pending_update_count?: number;
    last_error_date?: number;
    last_error_message?: string;
  };
};

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET") {
      return healthResponse(url, env);
    }

    if (url.pathname !== WEBHOOK_PATH) {
      return new Response("Not found", { status: 404 });
    }

    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";

    if (env.WEBHOOK_SECRET && !(await timingSafeEqual(secret, env.WEBHOOK_SECRET))) {
      return new Response("Unauthorized", { status: 401 });
    }

    const update = (await request.json()) as TelegramUpdate;

    try {
      await handleTelegramUpdate(update, env);
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "Telegram update handling failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );

      return new Response("Telegram update handling failed", { status: 500 });
    }

    return new Response("OK");
  },
};

async function healthResponse(url: URL, env: Env): Promise<Response> {
  if (url.pathname === "/" || url.pathname === "/health") {
    return Response.json({
      ok: true,
      service: "upsound-track-bot",
      webhookPath: WEBHOOK_PATH,
    });
  }

  if (url.pathname === "/debug") {
    return Response.json({
      ok: true,
      hasBotToken: typeof env.BOT_TOKEN === "string" && env.BOT_TOKEN.length > 0,
      hasWebhookSecret: typeof env.WEBHOOK_SECRET === "string" && env.WEBHOOK_SECRET.length > 0,
      webhookPath: WEBHOOK_PATH,
    });
  }

  if (url.pathname === "/debug/telegram") {
    return telegramDebugResponse(url.origin, env);
  }

  return new Response("Not found", { status: 404 });
}

async function telegramDebugResponse(origin: string, env: Env): Promise<Response> {
  if (!env.BOT_TOKEN) {
    return Response.json(
      {
        ok: false,
        error: "BOT_TOKEN secret is not configured",
      },
      { status: 500 },
    );
  }

  const [meResponse, webhookResponse] = await Promise.all([
    fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getMe`),
    fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getWebhookInfo`),
  ]);
  const me = (await meResponse.json()) as TelegramApiResponse;
  const webhook = (await webhookResponse.json()) as TelegramApiResponse;

  return Response.json({
    ok: meResponse.ok && webhookResponse.ok,
    bot: {
      ok: me.ok,
      username: me.result?.username,
      error: me.description,
    },
    webhook: {
      ok: webhook.ok,
      url: webhook.result?.url,
      pendingUpdateCount: webhook.result?.pending_update_count,
      lastErrorDate: webhook.result?.last_error_date,
      lastErrorMessage: webhook.result?.last_error_message,
    },
    expectedWebhookUrl: `${origin}${WEBHOOK_PATH}`,
    hasWebhookSecret: typeof env.WEBHOOK_SECRET === "string" && env.WEBHOOK_SECRET.length > 0,
  });
}

async function handleTelegramUpdate(update: TelegramUpdate, env: Env): Promise<void> {
  if (!env.BOT_TOKEN) {
    throw new Error("BOT_TOKEN secret is not configured");
  }

  const message = update.message;

  if (!message?.chat?.id) {
    return;
  }

  const chatId = message.chat.id;
  const text = typeof message.text === "string" ? message.text : "";

  if (text === "/start") {
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      "Привет! Пришлите ссылку на трек в Яндекс.Музыке, а я верну название, артиста и длительность.",
    );
    return;
  }

  if (text === "/help") {
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      "Отправьте ссылку вида https://music.yandex.ru/album/123/track/456",
    );
    return;
  }

  if (!text) {
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      "Пришлите текстовое сообщение со ссылкой на трек Яндекс.Музыки.",
    );
    return;
  }

  const trackUrl = parseYandexTrackUrl(text);

  if (!trackUrl) {
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      "Не нашел ссылку на трек Яндекс.Музыки. Пришлите ссылку вида https://music.yandex.ru/album/123/track/456",
    );
    return;
  }

  try {
    const track = await fetchTrackInfo(trackUrl);
    await sendTelegramMessage(env.BOT_TOKEN, chatId, formatTrackMessage(track));
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "Track lookup failed",
        error: error instanceof Error ? error.message : String(error),
        url: trackUrl.canonicalUrl,
      }),
    );

    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      "Не получилось получить данные по этой ссылке. Проверьте, что трек доступен публично, и попробуйте еще раз.",
    );
  }
}

async function sendTelegramMessage(
  botToken: string,
  chatId: number | string,
  text: string,
): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Telegram sendMessage failed: ${response.status} ${errorBody}`);
  }
}

function parseYandexTrackUrl(text: string): TrackUrlParts | null {
  const match = text.match(/https?:\/\/[^\s<>"']+/i);

  if (!match) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(match[0]);
  } catch {
    return null;
  }

  if (!["music.yandex.ru", "music.yandex.com"].includes(url.hostname.toLowerCase())) {
    return null;
  }

  const parts = url.pathname.split("/").filter(Boolean);
  const trackIndex = parts.indexOf("track");

  if (trackIndex === -1 || !parts[trackIndex + 1]) {
    return null;
  }

  const albumIndex = parts.indexOf("album");

  return {
    canonicalUrl: `https://${url.hostname}${url.pathname}`,
    albumId: albumIndex === -1 ? undefined : parts[albumIndex + 1],
    trackId: parts[trackIndex + 1],
  };
}

async function fetchTrackInfo(parts: TrackUrlParts): Promise<TrackInfo> {
  const handlerResult = await fetchFromYandexHandler(parts);

  if (handlerResult) {
    return handlerResult;
  }

  const htmlResult = await fetchFromTrackPage(parts);

  if (htmlResult) {
    return htmlResult;
  }

  throw new Error("No track metadata found");
}

async function fetchFromYandexHandler(parts: TrackUrlParts): Promise<TrackInfo | null> {
  if (!parts.albumId) {
    return null;
  }

  const apiUrl = new URL("https://music.yandex.ru/handlers/track.jsx");
  apiUrl.searchParams.set("track", `${parts.trackId}:${parts.albumId}`);
  apiUrl.searchParams.set("lang", "ru");
  apiUrl.searchParams.set("external-domain", "music.yandex.ru");
  apiUrl.searchParams.set("overembed", "false");

  const response = await fetch(apiUrl, {
    headers: yandexRequestHeaders(parts.canonicalUrl),
  });

  if (!response.ok) {
    return null;
  }

  const body = await readTextWithLimit(response);
  const data = JSON.parse(body) as unknown;
  const track = normalizeHandlerTrack(data);

  if (!track?.title || !track.artists?.length) {
    return null;
  }

  const durationMs = typeof track.durationMs === "number" ? track.durationMs : track.duration;

  return {
    title: track.title,
    artist: track.artists.map((artist) => artist.name).filter(Boolean).join(", "),
    duration: formatDuration(durationMs),
    sourceUrl: parts.canonicalUrl,
  };
}

async function fetchFromTrackPage(parts: TrackUrlParts): Promise<TrackInfo | null> {
  const response = await fetch(parts.canonicalUrl, {
    headers: yandexRequestHeaders(parts.canonicalUrl),
  });

  if (!response.ok) {
    return null;
  }

  const html = await readTextWithLimit(response);
  const ogTitle = extractMetaContent(html, "og:title") ?? extractMetaContent(html, "twitter:title");
  const ogDescription =
    extractMetaContent(html, "og:description") ?? extractMetaContent(html, "description");
  const parsedTitle = parseTitleFromText(ogTitle);
  const parsedArtist = parseArtistFromText(ogTitle, ogDescription);

  if (!parsedTitle || !parsedArtist) {
    return null;
  }

  return {
    title: parsedTitle,
    artist: parsedArtist,
    duration: extractDurationFromHtml(html),
    sourceUrl: parts.canonicalUrl,
  };
}

function normalizeHandlerTrack(data: unknown): HandlerTrack | null {
  const root = asRecord(data);
  const rawTrack = root?.track ?? data;
  const track = asRecord(rawTrack);

  if (!track) {
    return null;
  }

  const artists = Array.isArray(track.artists)
    ? track.artists
        .map((artist) => asRecord(artist))
        .filter((artist): artist is Record<string, unknown> => artist !== null)
        .map((artist) => ({ name: asString(artist.name) }))
        .filter((artist): artist is { name: string } => Boolean(artist.name))
    : undefined;

  return {
    title: asString(track.title),
    durationMs: asNumber(track.durationMs),
    duration: asNumber(track.duration),
    artists,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function yandexRequestHeaders(referer: string): HeadersInit {
  return {
    Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "ru,en;q=0.9",
    Referer: referer,
    "User-Agent":
      "Mozilla/5.0 (compatible; UpSoundMusicBot/1.0; +https://workers.cloudflare.com/)",
  };
}

async function readTextWithLimit(response: Response): Promise<string> {
  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      size += value.byteLength;

      if (size > MAX_BODY_BYTES) {
        await reader.cancel("Response body is too large");
        break;
      }

      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }

  chunks.push(decoder.decode());
  return chunks.join("");
}

function extractMetaContent(html: string, property: string): string | null {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];

  for (const tag of tags) {
    const name = getHtmlAttribute(tag, "property") ?? getHtmlAttribute(tag, "name");

    if (name === property) {
      return decodeHtmlEntities(getHtmlAttribute(tag, "content") ?? "");
    }
  }

  return null;
}

function getHtmlAttribute(tag: string, attribute: string): string | null {
  const pattern = new RegExp(`${attribute}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = tag.match(pattern);

  return match?.[2] ?? match?.[3] ?? match?.[4] ?? null;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

function parseTitleFromText(text?: string | null): string | null {
  if (!text) {
    return null;
  }

  const quoted = text.match(/[«"]([^»"]+)[»"]/);

  if (quoted?.[1]) {
    return cleanupTitle(quoted[1]);
  }

  const [firstPart] = text.split(/\s[—-]\s/);
  return cleanupTitle(firstPart);
}

function parseArtistFromText(title?: string | null, description?: string | null): string | null {
  const descriptionArtist = description?.match(/(?:исполнитель|артист|от)\s+([^.;]+)/i)?.[1];

  if (descriptionArtist) {
    return cleanupArtist(descriptionArtist);
  }

  const titleParts = title?.split(/\s[—-]\s/).map((part) => part.trim()) ?? [];

  if (titleParts.length > 1) {
    return cleanupArtist(titleParts[1]);
  }

  return null;
}

function cleanupTitle(value: string): string {
  return value.replace(/\s*слушать.*$/i, "").trim();
}

function cleanupArtist(value: string): string {
  return value
    .replace(/\s+на\s+Яндекс(?:\.\s*Музыке| Музыке)?.*$/i, "")
    .replace(/\s*слушать.*$/i, "")
    .trim();
}

function extractDurationFromHtml(html: string): string {
  const metaDuration = extractMetaContent(html, "music:duration");
  const metaSeconds = metaDuration ? Number.parseInt(metaDuration, 10) : Number.NaN;

  if (Number.isFinite(metaSeconds)) {
    return formatDuration(metaSeconds * 1000);
  }

  const durationMs = html.match(/"durationMs"\s*:\s*(\d+)/)?.[1];

  if (durationMs) {
    return formatDuration(Number.parseInt(durationMs, 10));
  }

  const isoDuration = html.match(/"duration"\s*:\s*"(PT[^"]+)"/)?.[1];

  if (isoDuration) {
    return formatIsoDuration(isoDuration);
  }

  return "не указана";
}

function formatDuration(durationMs?: number): string {
  if (!durationMs || !Number.isFinite(durationMs)) {
    return "не указана";
  }

  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function formatIsoDuration(duration: string): string {
  const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);

  if (!match) {
    return "не указана";
  }

  const hours = Number.parseInt(match[1] ?? "0", 10);
  const minutes = Number.parseInt(match[2] ?? "0", 10);
  const seconds = Number.parseInt(match[3] ?? "0", 10);
  const totalMinutes = hours * 60 + minutes;

  return `${totalMinutes}:${seconds.toString().padStart(2, "0")}`;
}

function formatTrackMessage(track: TrackInfo): string {
  return [
    `Название: ${track.title}`,
    `Артист: ${track.artist}`,
    `Длительность: ${track.duration}`,
    `Ссылка: ${track.sourceUrl}`,
  ].join("\n");
}

async function timingSafeEqual(left: string, right: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(left)),
    crypto.subtle.digest("SHA-256", encoder.encode(right)),
  ]);
  const leftBytes = new Uint8Array(leftHash);
  const rightBytes = new Uint8Array(rightHash);
  let difference = 0;

  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }

  return difference === 0;
}

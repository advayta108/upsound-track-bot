# UpSound Track Bot

Telegram-бот для Cloudflare Workers. Бот принимает ссылку на трек в Яндекс.Музыке и возвращает название, артиста и длительность.

Проект написан на TypeScript и компилируется в JavaScript-файл для вставки в Cloudflare Worker через Dashboard.

## Возможности

- `/start` и `/help` с краткой инструкцией.
- Прием ссылок вида `https://music.yandex.ru/album/123/track/456`.
- Получение метаданных через публичный handler Яндекс.Музыки.
- Fallback на Open Graph/meta-данные публичной страницы трека.
- Диагностика Worker на `/debug` и `/debug/telegram`.

## Подготовка

Установите зависимости:

```bash
npm install
```

Соберите Worker:

```bash
npm run build
```

После сборки готовый файл будет в:

```text
dist/index.js
```

## Деплой в Cloudflare без Wrangler

1. Откройте Cloudflare Dashboard.
2. Перейдите в `Workers & Pages`.
3. Создайте Worker.
4. Откройте `Edit code`.
5. Вставьте содержимое `dist/index.js`.
6. Нажмите `Deploy`.
7. В `Settings` -> `Variables and Secrets` добавьте secrets:

```text
BOT_TOKEN=123456789:telegram-token-from-botfather
WEBHOOK_SECRET=random-secret-string
```

`BOT_TOKEN` нужно получить у `@BotFather`. `WEBHOOK_SECRET` можно задать любым случайным значением, главное использовать то же значение при создании webhook.

## Создание Telegram Webhook

После деплоя Worker скопируйте его URL, например:

```text
https://upsound.advnodes.workers.dev
```

Затем откройте в браузере:

```text
https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook?url=https://upsound.advnodes.workers.dev/telegram/webhook&secret_token=<WEBHOOK_SECRET>
```

Telegram должен вернуть:

```json
{"ok":true,"result":true,"description":"Webhook was set"}
```

Проверить webhook можно через:

```text
https://upsound.advnodes.workers.dev/debug/telegram
```

В ответе поле `webhook.url` должно быть:

```text
https://upsound.advnodes.workers.dev/telegram/webhook
```

## Проверка

Откройте бота в Telegram и отправьте:

```text
/start
```

Затем отправьте ссылку на трек:

```text
https://music.yandex.ru/album/123456/track/789012
```

Бот должен ответить в формате:

```text
Название: ...
Артист: ...
Длительность: ...
Ссылка: ...
```

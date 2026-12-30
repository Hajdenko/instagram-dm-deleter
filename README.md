# Instagram DM Deleter

Bulk unsend your own Instagram direct messages and remove your own reactions, straight from the browser. No install, no dependencies, no password required.

> **Warning:** Unsending is permanent. This project is not affiliated with Instagram or Meta. Automating actions may break Instagram's Terms of Use and can get your account limited or suspended. Use at your own risk.

## Features

- Unsend your messages, remove your reactions, or both
- Filter by type: text, photos/videos/posts, voice messages, links
- Filter by words that a message must or must not contain
- Filter by a specific reaction emoji
- Limit by date range or by age in days
- Keep your newest N messages
- Cap the number of deleted items
- Test run mode (on by default) that deletes nothing
- Second click required before real deletion
- Automatic backoff (5, 15, 30, 60 min) when Instagram starts blocking
- Text backup of deleted items
- English and Czech Instagram interface
- Light and dark theme

## Usage

1. Open [instagram.com](https://www.instagram.com/) in a desktop browser and open a conversation.
2. Open the developer console (`F12`, or `Cmd+Option+J` in Chrome on macOS).
3. Paste the contents of [`instagram-dm-deleter.js`](instagram-dm-deleter.js) and press Enter. Chrome may first ask you to type `allow pasting`.
4. Click **Open Deleter**.
5. Check your username, set the filters and run a **Test run**.
6. If the log looks right, untick **Test run** and click **Delete** twice.

Reloading the page removes the script.

> Only paste code into the console if you have read it and trust it. It runs with full access to your logged in session.

## Options

| Option | Description |
| --- | --- |
| Your username | Used to tell your messages apart from others |
| Delete | My messages, my reactions, or both |
| Message type | Any, text, media, voice, links |
| Only if it contains | Comma separated words, any of them matches |
| Never if it contains | Comma separated words that protect a message |
| Only this reaction | Remove only this emoji |
| Keep my newest | Number of matching messages to keep |
| From / To | Date range, inclusive |
| Older than (days) | Only items older than this |
| Max items | Stop after this many |
| Pause between deletions | Delay in ms, default 250 |
| Test run | Log what would happen without deleting |

Date filters on reactions use the date of the message, not of the reaction.

## Backup

**Download backup of deleted items** saves a `.txt` file with the text of what was removed in the current page session. Media files are not saved. Download it before reloading the page.

## Privacy

The script makes no requests to third party servers. It only clicks through the Instagram interface. Your username and pause setting are stored in `localStorage`.

## Troubleshooting

| Problem | Try |
| --- | --- |
| `Chat not found` | Open a conversation and wait for it to load |
| Nothing gets deleted | Check the username and relax the filters |
| `Unknown date` in the log | The date format is not supported, the item is kept |
| Script stopped working | Instagram probably changed its markup, please open an issue |

Switching to another chat stops the run. Closing the panel does not.

## Contributing

Issues and pull requests are welcome. Please include your browser, interface language and the log output, with private content removed.

## License

[MIT](LICENSE)

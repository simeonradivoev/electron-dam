# Electron Digital Asset Manager (Electron DAM)
![](./assets/banner.png) 
## Project
A bundle based digital asset manager built on top of electron using React and typescript.
Based on the [Electron React Boilerplate](https://github.com/electron-react-boilerplate/electron-react-boilerplate)

I created this app because I got to a point where I had a ton of assets accumulated from asset packs, and I wanted a way to quickly view and manage those assets without having to import them into a game engine or fiddle around with them in the windows explorer. I also made it a lot easier to search for specific assets based on semantics so I can discover the right assets for my needs. Quick music preview as also a big thing, I wanted to quickly listen to lots of music similar to sites like [freesound.org](https://freesound.org/). Most features either depend on the file system and meta files, or human readable json databases so that tool change is low friction. This also hopefully avoids data loss and external or network storage can easily be utilized.

## Features
* 3D Model Preview of multiple formats
* Can handle large libraries
* HTML5 Video playback
* Importing bundles from:
  * Humble Bundle
  * itch.io (everything you own, or the collections you choose, without games unless you include them). Downloads can be zip, rar or 7z archives. The `.meta` files Unity keeps beside everything in a project are left out when they are extracted. It needs an [API key](https://itch.io/user/settings/api-keys) of your account, entered in Settings > Accounts
  * Fab and the Unity Asset Store (lists what you own, downloads stay in their own apps)
  * Unity packages (`.unitypackage`), either those Unity has already downloaded or files you choose. They are unpacked into folders, without Unity. "Download with Unity" on a Unity bundle opens it in Unity's Package Manager; once you download it there, it's unpacked into the bundle. Afterwards Unity's copy is moved to the Recycle Bin, unless you turn off *Clean Up Unity Downloads* in the settings. The app looks for Unity's downloads in the folder set under My Assets in Unity's preferences, and in the default one
* Audio Preview with visualization
* Easy Metadata Fetching with Ollama support
* Light/Dark Mode using [Blueprint JS](https://blueprintjs.com/)
* Tagging
* Metadata Generation/Extraction with Ollama support, or without it using bundled models
* Advanced searching and filtering including Semantic Search
* Filtering bundles by type, store and tags
* Finding sounds by what they sound like
* Stats and sorting
* Virtual Bundles, which can be linked to a folder you already have
* Compressed bundle Support
* Asset exporting
* Dragging files and folders into other apps, such as Unity, as if from File Explorer
* Finding and removing duplicate files, packs and sounds
* Collections of sounds and other files to keep for later
* Local MCP server so AI agents can find assets

## Supported formats
* 3D Models: (obj, fbx, glb, gltf, stl)
* Audio: (mp3, flac, wav, ogg)
* Images: (png, jpg, gif, svg, apng, ico, bmp, webp)
* Text: (md)
* Video: (mp4, mov, webm, mkv, avi, wmv)
* Archives: (zip)

## How To Use
I keep a minimal [wiki](https://github.com/simeonradivoev/electron-dam/wiki) as most features I've tried to make evident as much as I can in the UX or by adding tooltip all over the place.

## AI Agents (MCP)
Agents such as Claude Code can search your project through a local [MCP](https://modelcontextprotocol.io) server. Apart from collections it is read only. It is off by default, only reachable from your own computer and runs while the app is open.

1. Enable **MCP Server** in **Settings > Agents** and save.
2. Copy the connect command shown there and run it in a terminal. It looks like this:
   ```
   claude mcp add --transport http dam http://127.0.0.1:4455/mcp --header "Authorization: Bearer <token>"
   ```

| Tool | What it does |
| --- | --- |
| `library_overview` | Asset counts, metadata coverage and bundles |
| `search_assets` | Ranked search by name, tags and sound, with type, bundle, duration, match rate and sound similarity filters, and a maximum number of matches. Copies in other formats are merged |
| `list_folder` | Subfolders and assets of a folder or bundle, or all assets at any depth |
| `find_similar_sounds` | Sounds or songs that are like a given one, with bundle, duration and similarity filters, a maximum number of matches, and an option to leave out its own bundle |
| `get_asset` | File paths, license, metadata and measurements of up to 5 assets |
| `preview_asset` | Images of textures, bundle covers and models you have viewed |
| `list_collections`, `get_collection` | Your collections and the files in them |
| `create_collection`, `update_collection`, `add_to_collection`, `remove_from_collection`, `delete_collection` | Make, rename and describe collections, and add or remove files. Files themselves are never changed |

Most agents can't hear, so audio is decoded and measured for them: length, silence, loudness, attack, decay, brightness, number of events and how well it loops. Assets inside zip files are not searchable yet.

## Sound Search
Finds audio by what it sounds like, for example "dull metal impact", even if the files have meaningless names. It is used by the search page and by agents.

Start it in **Settings > Sound Search**. It downloads a [CLAP](https://huggingface.co/laion/larger_clap_general) model (about 410 MB) once and then processes every sound on your computer, on the graphics card if possible. This takes a while on big libraries: an estimated 45 minutes for 9,000 sounds on an RTX 3080. Progress, time left and the resources it uses are shown there and in the task list. It can be stopped at any time and continued later, and new sounds are picked up the next time the project opens.

* **Search page:** sounds that match are mixed into the results. **By Sound** only finds sounds, by what they sound like, and puts ones that also have the words in their name first.
* **Similar sounds:** the details of a sound or song show the ones most like it, with buttons to play them at the player's volume and **Show All** for the rest. **Find Similar Sounds** is also in the context menus. It compares what the model hears, such as the kind of sound, instruments and mood, and the length, brightness, noisiness and tone. Sounds processed by an older version are only compared by what the model hears until you click **Measure Sounds** in the settings, which reads all of them once.
* **What it hears:** processed sounds are listed in the settings with words for what the model hears. The words are also shown where a sound is played.
* **Tags:** once it is set up, generating metadata for sounds uses it, without Ollama. Tags come from names and descriptions that fit the sound, and from the [Universal Category System](https://universalcategorysystem.com) and AudioSet. Tags you added are kept.

It is good at kinds of sounds and moods, and weak at exact counts, spoken words, negation ("without") and clips under half a second.

## Duplicates
**Duplicates** in the side menu scans the library for:

* **Identical files:** the same content, wherever it is and whatever it's called, including files inside zip files. Files are compared by content, only those of the same size are read, and what was read is remembered so scanning again is quick.
* **Duplicate packs:** bundles, zip files and folders whose files are mostly in other packs, such as a pack downloaded twice or a zip file next to its extracted folder.
* **Near-identical sounds:** sounds that Sound Search finds almost the same, like re-encoded or trimmed copies. Only sounds it has processed are compared.

Each scan writes a report with steps to follow to `.dam-reports` in the project. Nothing is selected for removal but what the scan suggests: for identical files the copy with tags or a description is kept, then the one in the larger pack, and a pack is suggested when another pack has all of its files. Near-identical sounds are never selected for you, but **Select All** selects all but the kept one of each group shown. You can change all of it before pressing **Remove Selected**.

Removed files and packs go to the Recycle Bin, together with their tags and descriptions. Right before that, each file is compared byte for byte with a copy that stays, and skipped if there is none. A pack is skipped if it also holds files the app doesn't list, like documents, as they would be lost with it. A log of what was moved and where the copies are is written next to the report.

## Collections
**Collections** in the side menu keep sounds and other files you want to use later, such as the sounds picked for a level. Add files with **Add to Collection** in the context menu of the explorer, of search results (all selected files at once) and of similar sounds, either to an existing collection or a new one.

On the collections page you can rename a collection and give it a description by clicking them, play sounds, drag files into other apps, and remove files with the cross, the context menu or the Delete key, which can be undone from the message that follows. Files that were moved or deleted since are marked as missing and can be removed all at once. Deleting a collection keeps its files.

Agents can use collections through the MCP server, for example to put together sounds you asked for, and the page updates when they do.

## Your Data
Tags, descriptions and bundles are stored in readable files next to your assets, and collections in the project's `dam-database.db`, and older projects keep working. If opening one has to change files, they are first copied to `.dam-backup` in the project. Everything in `.cache` can be deleted and is made again. Duplicate reports are written to `.dam-reports`.

## Roadmap
You can check the [Enchantments](https://github.com/simeonradivoev/electron-dam/issues?q=is%3Aissue%20state%3Aopen%20label%3Aenhancement) but mostly I add things I find useful or missing. I am more of a hands off person as I have lots of active projects, so I may not be consistent but I did try and make the asset management be file based avoiding losses on tool change. 

## Screenshots
![AudioPreview](.github/Screenshots/electron_mx0DTr60kQ.png)
![BundlesGrid](.github/Screenshots/electron_NxIUXz8iCN.png)
![HomeScreen](.github/Screenshots/electron_OCFSKhu24y.png)
![Search](.github/Screenshots/electron_e3yhcIeTfX.png)
![BundlePreview](.github/Screenshots/electron_zLNclm1mOu.png)
![BundlePreview](.github/Screenshots/electron_MzX5N9h0ds.png)
![ModelPreview](.github/Screenshots/electron_UGd604YMdN.png)
### Dark Mode
![DarkMode](.github/Screenshots/electron_ONLVP4GnkT.png)

## 🔩 Technology Stack
* [Three.js](https://github.com/mrdoob/three.js/) and [threepipe](https://github.com/repalash/threepipe)
* [Transformers.js](https://github.com/huggingface/transformers.js)
* [Orama](https://github.com/oramasearch/orama)
* [LokiJS](https://github.com/techfort/LokiJS)
* [Electron](https://github.com/electron/electron)
* [React](https://github.com/facebook/react)
* [Blueprint.js](https://github.com/palantir/blueprint)
* [Wavesurfer.js](https://wavesurfer-js.org/)
* [React Query](https://github.com/tanstack/query)
* [React Virtual](https://github.com/tanstack/virtual)
* [Headless Tree](https://github.com/lukasbach/headless-tree)

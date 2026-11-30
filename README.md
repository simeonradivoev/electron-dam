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
* Audio Preview with visualization
* Easy Metadata Fetching with Ollama support
* Light/Dark Mode using [Blueprint JS](https://blueprintjs.com/)
* Tagging
* Metadata Generation/Extraction with Ollama support
* Advanced searching and filtering including Semantic Search
* Stats and sorting
* Virtual Bundles
* Compressed bundle Support
* Asset exporting
* Local MCP server so AI agents can find assets

## Supported formats
* 3D Models: (obj, fbx, gltf, stl)
* Audio: (mp3, flac, wav, ogg)
* Images: (png, jpg, gif, svg, apng, ico, bmp, webp)
* Text: (txt, md)
* Video: (mp4, mov, webm, mkv)

## How To Use
I keep a minimal [wiki](https://github.com/simeonradivoev/electron-dam/wiki) as most features I've tried to make evident as much as I can in the UX or by adding tooltip all over the place.

## AI Agents (MCP)
Agents such as Claude Code can search your project through a local [MCP](https://modelcontextprotocol.io) server. It is read only, off by default, only reachable from your own computer and runs while the app is open.

1. Enable **MCP Server** in **Settings > Agents** and save.
2. Copy the connect command shown there and run it in a terminal. It looks like this:
   ```
   claude mcp add --transport http dam http://127.0.0.1:4455/mcp --header "Authorization: Bearer <token>"
   ```

| Tool | What it does |
| --- | --- |
| `library_overview` | Asset counts, metadata coverage and bundles |
| `search_assets` | Ranked search by name, tags and sound, with type, bundle and duration filters. Copies in other formats are merged |
| `find_similar_sounds` | Audio that sounds like a given file |
| `get_asset` | File paths, license, metadata and measurements of up to 5 assets |
| `preview_asset` | Images of textures, bundle covers and models you have viewed |

Most agents can't hear, so audio is decoded and measured for them: length, silence, loudness, attack, decay, brightness, number of events and how well it loops. Assets inside zip files are not searchable yet.

### Sound Search
Agents can also find audio by what it sounds like, for example "dull metal impact", even if the files have meaningless names. Start it in **Settings > Sound Search**. It downloads a [CLAP](https://huggingface.co/laion/larger_clap_general) model (about 410 MB) once and then processes every sound on your computer, on the graphics card if possible. This takes a while on big libraries. Progress, time left and the resources it uses are shown there and in the task list. What was processed is listed there too, with words for what the model hears, which are also shown where a sound is played. The search page also finds sounds this way: they are mixed into the results, **By Sound** ignores names completely, and **Find Similar Sounds** is in the context menus. Once it is set up, sounds are also tagged with it, without Ollama. Tags come from names and descriptions that fit the sound, and from the [Universal Category System](https://universalcategorysystem.com) and AudioSet. It can be stopped at any time and continued later, and new sounds are picked up the next time the project opens.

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
* [ASSIMP](https://github.com/assimp/assimp)
* [Three.js](https://github.com/mrdoob/three.js/)
* [Electron](https://github.com/electron/electron)
* [React](https://github.com/facebook/react)
* [Blueprint.js](https://github.com/palantir/blueprint)
* [Wavesurfer.js](https://wavesurfer-js.org/)
* [React Query](https://github.com/tanstack/query)
* [React Virtual](https://github.com/tanstack/virtual)
* [Headless Tree](https://github.com/lukasbach/headless-tree)

<h1 align="center">Naughty Elf</h1>
<p align="center"><b>Someone in Santa's workshop is sabotaging Christmas.</b><br>A live party game for your group chat. Wrap gifts, spot the saboteur, vote them out.</p>
<p align="center">Free. No accounts. Nothing to install. Built on <b>Netlify Server</b> for Netlify Unwrapped.</p>

<p align="center"><a href="https://naughty-elf.netlify.app/"><b>Play it</b></a> · <a href="https://youtu.be/YOUR-VIDEO-ID">Watch the demo</a></p>

<p align="center">
  <img src="docs/screenshots/home.png" width="22%" alt="Home">
  <img src="docs/screenshots/work.png" width="22%" alt="Working a shift">
  <img src="docs/screenshots/vote.png" width="22%" alt="Voting">
</p>
<p align="center"><img src="docs/screenshots/big-screen.png" width="70%" alt="Big screen view"></p>

## The game

Four to ten elves. Everyone gets a secret role on their own phone: **Helper**, except one **Naughty Elf** (two in games of eight or more).

1. **Work the shift.** Helpers wrap gifts and sort toys to fill the gift pile.
2. **Sabotage.** The Naughty Elf secretly jams the station they work at. A jam spoils gifts and tells everyone which station broke and who was working there. Stations are reshuffled every round, so suspects overlap.
3. **Meeting and vote.** Everyone argues, then votes one elf off the floor. Voted-out elves reveal their role.
4. **Win.** Helpers win by finishing the gift pile or voting out every Naughty Elf. The Naughty Elf wins by outnumbering the helpers or running out the clock.

**Play alone** with one tap: the workshop fills with five bot elves that work, argue and vote.
**Play together:** share the invite link. Open `/tv/CODE` on a TV or laptop for a big-screen view that never shows secret roles.

## Why it needs Netlify Server

The whole game is one long-running Node server (`netlify/server/index.mjs`, no dependencies) that holds every room in memory and streams a tailored view to each phone over Server-Sent Events.

- **Private by construction.** The server sends each phone only its own role. A player's page data never contains anyone else's role, and the big screen gets public state only.
- **Fair by construction.** When the game starts, the server publishes `SHA-256(salt + ":" + roles)`. At the end it reveals the salt and roles, and every browser re-computes the hash. The host cannot choose or change who the Naughty Elf is.
- **Server-authoritative.** Jam cooldowns, sort answers, timing, votes and win conditions are all decided on the server.
- **One clock.** Every phone and the big screen count down against the server's clock, so the meeting starts at the same moment everywhere.

## Run it

```bash
npm run dev      # http://localhost:8888
npm test         # server simulation: privacy, fairness proof, bots, meetings, votes, big screen
```

Deploy by importing the repo into Netlify. `netlify.toml` serves `public/` and routes `/r/*` and `/tv/*` to the app. Everything under `/api/` is handled by the Netlify Server entry.

## Honest limits

- Rooms live in memory. A redeploy or restart ends live games, so don't deploy mid-game.
- Netlify Server's free plan runs one instance. That is plenty for a party game, but it caps how many games run at once (the server allows 300 rooms).
- The Naughty Elf's gifts look real but don't count, so a quiet saboteur is hard to catch. That is by design.

MIT licensed.

# Season Grid

An offline TV show search and ranker. Install it from Safari on iPad or iPhone (Share, then Add to Home Screen) and it works in airplane mode.

- 581 shows bundled. Add more from the Data tab while online.
- Search by name, genre, sub-genre and category; sort by highest rated, best episode, consistency and more.
- Every show has a season-by-season grid of episode blocks colored by rating, with its highest and lowest rated episodes marked.
- Tap an episode for its picture, air date, rating, runtime, summary, cast and guest stars. Tap an actor to see their other shows.
- Rate shows you love, and the Critics tab finds critics whose scores track yours and ranks other shows by what they liked.

Data: show and episode ratings from [TVmaze](https://www.tvmaze.com) (CC BY-SA 4.0). Rotten Tomatoes and Metacritic scores come from OMDb when you add a free key in the Data tab. The built-in critic panel is simulated example data until real critic scores are imported.

## Editing

Edit files in `src/`, then run `python3 build.py` from a folder that has `src/` and `dist/`, and copy `dist/*` here. Bump `VERSION` in `sw.js` so installed copies pick up the change.

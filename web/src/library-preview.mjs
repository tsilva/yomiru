const doraemonId = "tt4083422";

// https://v3-cinemeta.strem.io/meta/series/tt4083422.json groups season 1 stories by broadcast.
const doraemonSeasonOne = [
  [1, "The Fishing Pond in My Study Room / The Time Machine is Lost! / Remember! The Excitement of That Day"],
  [2, "Wriggle Slowly / Nobita's Bride"],
  [3, "The Dictator Switch"],
  [4, "The Sonic Oscillation Terror Machine / The Almighty Pass"],
  [5, "The Time Cloth / The Dandelions Fly Off into the Sky"],
  [6, "(Secret) Spy Operation / Hello, Alien"],
  [7, "Nobita's Underground Country"],
  [8, "The Substitution Rope Story / Cartoonist Jaiko"],
  [9, "Doraemon's Everywhere / Heart Cologne"],
  [10, "My Love Just Won't Stop~Meow / Bottle Cap Collection"],
  [11, "The Odd, Odd Umbrellas / Now-Now Stick"],
  [12, "I Got 100%, For Once in My Life... / The Cursing Camera / Star Wars in My Attic"],
  [13, "The Transformation Biscuits / Goodbye, Shizuka"],
  [14, "The Debut of the Mood-Changing Orchestra! / The Friend Circle"],
  [15, "Wrestling Killer / The Woodcutter's Spring"],
  [16, "Doraemon's Big Prediction / A Girl Like White Lilies"],
  [17, "Borrowing in the Shade / Memorization Bread for Testing"],
  [18, "Antique Competition / Ghost Lamp"],
  [19, "Dream Wind Chime / Dress-Up Camera"],
  [20, "Ancestors, Come On"],
  [21, "The Bow-Bow Grasshopper / Jaiko's Boyfriend = Nobita"],
  [22, "The Guidance Angel / My Home is Getting Farther and Farther Away"],
  [23, "Ah, Love, Love, Love! / Operation: Sleeping Dekisugi"],
  [24, "The Good Ol' Days / Treasure Planet"],
  [25, "Ayaushi! Lion Mask / Nobita Runs Away From Home for a Long Time"],
  [26, "Honest Tarō / The Head of the Gorgon"],
  [27, "Air Pistol / Werewolf Cream"],
  [28, "The All-Season Badge / Operation: Y Candle"],
  [29, "Kurō Miso / The Invincible Red Insect"],
  [30, "I Love You, Roboko / Voice Thickener"],
  [31, "N-S Badges / The Snail House Sure is Carefree"],
  [32, "Romance in the Snowy Mountain / The Big R/C Naval Battle / Eight Days in the Palace of the Dragon King"],
].map(([episode, title]) => {
  const id = `${doraemonId}:1:${episode}`;
  return {
    id, show: "Doraemon", season: 1, episode, title,
    translations: [], preview: true,
    stremioUrl: `stremio:///detail/series/${doraemonId}/${id}`,
  };
});

export function withGalleryPreviews(publishedRows) {
  const publishedIds = new Set(publishedRows.map(row => row.id));
  return [...publishedRows, ...doraemonSeasonOne.filter(row => !publishedIds.has(row.id))];
}

/* ------------------------------------------------------------------
   Portfolio content: edit this file to add, remove or reorder work.
   Order inside each folder = order on the page.
   House rule: no em/en dashes in any text shown on the site.

   Each entry:
     type      folder tab: "video" | "image" | "sound" | "songs"
     group     sub-section (Image: Scientific illustration / Photography /
               Logotype · Sound: Film & video / Soundtracks & ads / Voice-over)
     title     work title
     role      what you did (shown as the type/category)
     year      optional
     note      optional extra line (award, publication…)
     link      optional external link (DOI…)
     featured  true → the big highlight card at the top of the folder
     level     logos only: 1 (largest), 2 or 3
     media     { kind: "youtube", id }               → plays inline
               { kind: "soundcloud", track, secret } → plays inline
               { kind: "image", src }                → opens in the viewer
               { kind: "spotify", album }            → embedded player
               { kind: "external", href }            → opens in a new tab
     thumb     optional thumbnail (YouTube thumbs are automatic)
     artist, cover, listen   songs only
------------------------------------------------------------------- */

const UP = "assets/img/";
const WEB = "assets/img/web/";

/* Folder tabs on the page, in order. `id` matches each entry's `type`. */
window.CATEGORIES = [
  { id: "video", label: "Video", color: "sky",   blurb: "Science films, event recaps and explainers. From concept and script to camera, voice-over and edit." },
  { id: "image", label: "Image", color: "butter", blurb: "Scientific illustration, photography and visual identities." },
  { id: "sound", label: "Sound design", color: "sage", blurb: "Sound for film, podcasts and ads: design, recording, mixing, mastering, original scores and voice-over." },
  { id: "songs", label: "Singer-songwriter", color: "blush", blurb: "" },
];

window.PORTFOLIO = [
  /* ---------------- VIDEO ---------------- */
  { type: "video", group: "Science film", title: "The ESSEntial project", role: "Concept, script, voice-over, sound design, filming & editing", note: "A filamentous fungus with a scent. Centre of Biological Engineering.", media: { kind: "youtube", id: "ROi4beI5G-o" }, featured: true },
  { type: "video", group: "Event film", title: "Pint of Science Braga: City", role: "Filming & editing", year: 2019, media: { kind: "youtube", id: "MZPjCAfcczM" } },
  { type: "video", group: "Virtual tour", title: "European Researchers' Night: INL Virtual Tour", role: "Filming & editing", year: 2020, media: { kind: "youtube", id: "thaINEyHcFw" } },
  { type: "video", group: "Event film", title: "European Researchers' Night × Pint of Science", role: "Filming & editing", year: 2021, media: { kind: "youtube", id: "XXMJB-hM1xc" } },
  { type: "video", group: "Event film", title: "Pint of Science Braga: Day 1", role: "Filming & editing", year: 2019, media: { kind: "youtube", id: "udgY0tuuiyw" } },
  { type: "video", group: "Event film", title: "Pint of Science Braga: Day 2", role: "Filming & editing", year: 2019, media: { kind: "youtube", id: "8vE_H7wowVs" } },
  { type: "video", group: "Event film", title: "Pint of Science Braga: Day 3", role: "Filming & editing", year: 2019, media: { kind: "youtube", id: "GgulC1sbp0w" } },
  { type: "video", group: "Event film", title: "Pint of Science Braga: City", role: "Filming & editing", year: 2020, media: { kind: "youtube", id: "P0NWm81u38Y" } },
  { type: "video", group: "Event film", title: "Pint of Science: SETRA", role: "Filming & editing", year: 2020, media: { kind: "youtube", id: "4sIo1aaW5iE" } },
  { type: "video", group: "Event film", title: "Pint of Science: MAVY", role: "Filming & editing", year: 2021, media: { kind: "youtube", id: "zcO99m-bPf0" } },
  { type: "video", group: "Science film", title: "EcoBioInks", role: "Filming & editing", media: { kind: "youtube", id: "ju5KfrdMlJ4" } },
  { type: "video", group: "Science film", title: "Biovino", role: "Filming & editing", media: { kind: "youtube", id: "XiEzJK0ddQ0" } },
  { type: "video", group: "Educational", title: "Molecular Biology: practical class", role: "Filming & editing", media: { kind: "youtube", id: "8LB-IeWhoDM" } },

  /* ---------------- IMAGE · Scientific illustration ---------------- */
  { type: "image", group: "Scientific illustration", title: "CRISPR-Cas9: o futuro hoje", role: "Illustration", note: "Contest “Comunicação de Ciência em Microbiologia”, Portuguese Society of Microbiology. Featured in the eBook.", media: { kind: "image", src: UP + "carlos-e-costa-crispr-cas9-o-futuro-hoje.jpg" }, featured: true },
  { type: "image", group: "Scientific illustration", title: "PCR: Methods and Protocols, 2nd ed.", role: "Book cover", media: { kind: "image", src: UP + "pcr-book-cover-final-comp.jpg" } },
  { type: "image", group: "Scientific illustration", title: "Molecular Biotechnology workflow", role: "Infographic", year: 2019, note: "Laboratory of Molecular Biotechnology @ CEB, ExpoBioTec ’19", media: { kind: "image", src: UP + "poster-semana-c-t-23.jpg" } },
  { type: "image", group: "Scientific illustration", title: "Metabolic engineering of S. cerevisiae", role: "Article figure", year: 2021, note: "Baptista & Costa et al., Biotechnology Advances", link: "https://doi.org/10.1016/j.biotechadv.2021.107697", media: { kind: "image", src: UP + "xylose-p.png" } },
  { type: "image", group: "Scientific illustration", title: "ESSEntial project fluxogram", role: "Graphical abstract", note: "PTDC/BII-BTI/1858/2021", media: { kind: "image", src: UP + "figure-2-fluxogram.jpg" } },
  { type: "image", group: "Scientific illustration", title: "Valorisation of wine wastes", role: "Article figure", year: 2022, note: "Costa et al., Green Chemistry", link: "https://doi.org/10.1039/D2GC02429B", media: { kind: "image", src: UP + "fig-1-clean-01.jpg" } },
  { type: "image", group: "Scientific illustration", title: "Resveratrol from lactose-rich wastes", role: "Article figure", year: 2022, note: "Costa et al., Bioresource Technology", link: "https://doi.org/10.1016/j.biortech.2022.127463", media: { kind: "image", src: UP + "fig-1.jpg" } },

  /* ---------------- IMAGE · Photography ---------------- */
  { type: "image", group: "Photography", title: "Japan, 2023", role: "Photography", media: { kind: "image", src: UP + "japan2023-114.jpg" } },
  { type: "image", group: "Photography", title: "Untitled", role: "Photography", media: { kind: "image", src: UP + "img-2703_orig.jpg" } },
  { type: "image", group: "Photography", title: "Japan, 2023", role: "Photography", media: { kind: "image", src: UP + "japan2023-4_orig.jpg" } },
  { type: "image", group: "Photography", title: "Japan, 2023", role: "Photography", media: { kind: "image", src: UP + "japan2023-232_orig.jpg" } },
  { type: "image", group: "Photography", title: "Japan, 2023", role: "Photography", media: { kind: "image", src: UP + "japan2023-235_orig.jpg" } },
  { type: "image", group: "Photography", title: "Japan, 2023", role: "Photography", media: { kind: "image", src: UP + "japan2023-133.jpg" } },

  /* ---------------- IMAGE · Logotype (level 1 = largest) ---------------- */
  { type: "image", group: "Logotype", level: 1, title: "Personal brand", role: "Logo", media: { kind: "image", src: UP + "cec-personal-logo-freenlancer-06.jpg" } },
  { type: "image", group: "Logotype", level: 1, title: "REACTORS 5.0", role: "Logo", note: "ERA Chair research project", media: { kind: "image", src: WEB + "reactors.jpg" } },
  { type: "image", group: "Logotype", level: 2, title: "CoMix", role: "Logo", note: "Research project", media: { kind: "image", src: WEB + "comix.jpg" } },
  { type: "image", group: "Logotype", level: 2, title: "BiofilmsON’26", role: "Logo", note: "BiofilmsON’26, the 6th edition of our Practical Course & Symposium on Biofilms", media: { kind: "image", src: WEB + "biofilms-on.jpg" } },
  { type: "image", group: "Logotype", level: 2, title: "Ten Pad", role: "Logo", note: "Book club by David Sáez", media: { kind: "image", src: UP + "ten-pad.jpg" } },
  { type: "image", group: "Logotype", level: 2, title: "Superfuncional", role: "Logo", note: "David Sáez Superfuncional Programme", media: { kind: "image", src: WEB + "ds-logo.jpg" } },
  { type: "image", group: "Logotype", level: 3, title: "Narajylla", role: "Logo", note: "Independent music label", media: { kind: "image", src: UP + "narajylla.jpg" } },
  { type: "image", group: "Logotype", level: 3, title: "BioPrefer", role: "Logo", note: "Research group, Centre of Biological Engineering, University of Minho", media: { kind: "image", src: WEB + "logo-bioprefer-sq-green-small.jpg" } },
  { type: "image", group: "Logotype", level: 3, title: "InovPastel", role: "Logo", year: 2022, note: "Winner of Prémio Empreendedorismo e Inovação Crédito Agrícola", media: { kind: "image", src: WEB + "inovpastel-logo-png.png" } },
  { type: "image", group: "Logotype", level: 3, title: "BioMiMiC", role: "Logo", note: "Research project", media: { kind: "image", src: WEB + "biomimic.jpg" } },
  { type: "image", group: "Logotype", level: 3, title: "CardioSensing", role: "Logo", note: "Research project", media: { kind: "image", src: WEB + "cardiosensing.jpg" } },
  { type: "image", group: "Logotype", level: 3, title: "BeePro", role: "Logo", note: "Research project", media: { kind: "image", src: WEB + "beepro.jpg" } },

  /* ---------------- SOUND DESIGN ---------------- */
  { type: "sound", group: "Film & video", title: "Mind, Please Sit!", role: "Sound design, mixing & mastering", note: "Best Short Film, Gritnova Film Festival, Hollywood", media: { kind: "youtube", id: "UeVU8TeyV6E" }, featured: true },
  { type: "sound", group: "Film & video", title: "Project OSIRIS", role: "Sound design, mixing & mastering", note: "Award-winning short film", media: { kind: "youtube", id: "3YRlm-sieGw" } },
  { type: "sound", group: "Film & video", title: "PhD Chain Reaction: S01E01", role: "Producer, sound engineering, animation & editing", note: "Podcast, LABBELS Associate Laboratory", media: { kind: "youtube", id: "81DVc7ueWdw" } },
  { type: "sound", group: "Film & video", title: "Mesa Redonda: Sabores de Natal", role: "On-site recording, mixing & mastering", note: "Video podcast for Quê Bê", media: { kind: "youtube", id: "WbmOaqFXJgw" } },
  { type: "sound", group: "Soundtracks & ads", title: "Razia", role: "Original soundtrack: composition, sound FX, recording, mixing", media: { kind: "soundcloud", track: "1718588928", secret: "s-giGPqqJqJ5C" } },
  { type: "sound", group: "Soundtracks & ads", title: "Consequência", role: "Original soundtrack: composition, recording, mixing & mastering", media: { kind: "soundcloud", track: "1719014403", secret: "s-JHTAexxQlYo" } },
  { type: "sound", group: "Soundtracks & ads", title: "Miligram", role: "Commercial: composition, recording, mixing & mastering", media: { kind: "soundcloud", track: "1718588925", secret: "s-7qNQSNF8J6k" } },
  { type: "sound", group: "Soundtracks & ads", title: "Home (Cerveja Fanfe)", role: "Commercial: composition, recording, mixing & mastering", media: { kind: "soundcloud", track: "1718588922", secret: "s-xVdUb4rmSfd" } },
  { type: "sound", group: "Soundtracks & ads", title: "WIGO Media", role: "Sound design for an ad", note: "Instagram", media: { kind: "external", href: "https://www.instagram.com/reel/DFgI5Qqu9Cu/" } },
  { type: "sound", group: "Voice-over", title: "AP Carneiro: Spot", role: "Voice-over", note: "Institutional video", media: { kind: "youtube", id: "hZJ7zzcO4YE" } },
  { type: "sound", group: "Voice-over", title: "Pessegueiro Living & Building", role: "Voice-over", note: "Instagram", media: { kind: "external", href: "https://www.instagram.com/p/CN8ISfbBG-G/" } },

  /* ---------------- SINGER-SONGWRITER ---------------- */
  { type: "songs", group: "Album", artist: "Ezequiel", title: "Reflexo", role: "Composition, lyrics, guitars, keys & vocals", cover: WEB + "reflexo.jpg", bandcamp: "https://ezequielsoueu.bandcamp.com/album/reflexo", listen: { label: "listen on your favourite platform", href: "https://linktr.ee/eu.ezequiel" }, media: { kind: "spotify", album: "2z3nZsItpWUYUWGOuBzv5D" } },
  { type: "songs", group: "EP", artist: "Ezequiel", title: "Homem:oriente", role: "Composition, lyrics, guitar, keys, vocals, mixing & mastering", cover: WEB + "homem-oriente.jpg", bandcamp: "https://ezequielsoueu.bandcamp.com/album/homem-oriente", listen: { label: "listen on spotify", href: "https://open.spotify.com/album/3wcM2P4KjpT5juM3JuVv1q" }, media: null },
  { type: "songs", group: "EP", artist: "Quarto C", title: "Casa", role: "Composition, lyrics, guitar & vocals", cover: WEB + "casa-ep.jpg", bandcamp: "https://quartoc.bandcamp.com/album/casa-ep", listen: { label: "listen on bandcamp", href: "https://quartoc.bandcamp.com/album/casa-ep" }, media: null },
];

/* Photos used in the Singer-songwriter folder */
window.SONG_PHOTOS = {
  wide: WEB + "ez-wide.jpg",                         // parallax strip at the top
  row: [WEB + "ez3.jpg", WEB + "ez4.jpg", WEB + "ez2.jpg", WEB + "ez1.jpg"],
};

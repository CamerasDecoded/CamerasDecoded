/* =====================================================================
   CAMERAS DECODED — DUEL THEME LIBRARY (Cynetis-7)
   96 themes: 8 categories x 12. Each entry: slug, title (the theme,
   <= 60 chars), brief (<= 240 chars — the duel brief limit), category.

   This is the ONE data file for the library: edit themes here, logic
   never changes. Every brief is shootable in 24 hours by an
   intermediate with a mirrorless camera: what to shoot, the
   constraint, what wins. No guessing.

   window.CDDuelThemes:
     list                — all entries, in category order
     categories          — [{ id, label }] in display order
     bySlug(slug)        — entry or null
     findByTheme(t, b)   — library entry matching a duel's theme+brief
                           exactly (title + brief), else null
     shareUrlFor(t, b)   — deep link that opens the composer pre-filled
     runUrl(t, b)        — same link (Run this theme)
     shareTheme(t, b, onCopied) — navigator.share / clipboard fallback
   ===================================================================== */
(function () {
  'use strict';

  var CATEGORIES = [
    { id: 'street', label: 'Street' },
    { id: 'portrait', label: 'Portrait' },
    { id: 'night-light', label: 'Night & Light' },
    { id: 'motion', label: 'Motion' },
    { id: 'weird-fun', label: 'Weird & Fun' },
    { id: 'technical', label: 'Technical' },
    { id: 'story', label: 'Story' },
    { id: 'home-everyday', label: 'Home & Everyday' }
  ];

  var LIST = [
    /* ---------- Street ---------- */
    { slug: 'the-crossing', title: 'The Crossing', category: 'street',
      brief: 'One crosswalk, one hour. Shoot the moment strangers share a frame without knowing it. Best frame wins — no posed shots, no asking.' },
    { slug: 'corner-geometry', title: 'Corner Geometry', category: 'street',
      brief: 'One street corner. Shoot only the lines — shadows, curbs, building edges. No people. The frame that turns a corner into architecture wins.' },
    { slug: 'reflections-on-wet-pavement', title: 'Reflections on Wet Pavement', category: 'street',
      brief: 'After rain or a wet street: shoot only reflections. No direct subjects — the city upside down. Sharpest reflection with a story in it wins.' },
    { slug: 'the-waiting-game', title: 'The Waiting Game', category: 'street',
      brief: 'Bus stops, lines, benches. Shoot people waiting — hands, posture, patience. One subject, no faces needed. Most honest wait wins.' },
    { slug: 'sign-language', title: 'Sign Language', category: 'street',
      brief: 'Shoot street signs as the subject — cropped, layered, or against the sky. The sign has to say something about the place. Funniest or truest wins.' },
    { slug: 'rush-hour-blur', title: 'Rush Hour Blur', category: 'street',
      brief: 'Slow shutter in a crowd: one sharp subject standing still while everyone else blurs past. 1/15s or slower. Cleanest still-in-motion wins.' },
    { slug: 'alley-light', title: 'Alley Light', category: 'street',
      brief: 'Find one alley with a shaft of light. Shoot whatever crosses it — person, cat, dust. Only frames made inside that light count.' },
    { slug: 'windows-of-the-city', title: 'Windows of the City', category: 'street',
      brief: 'Shoot through or into one window — cafe, shop, bus. Layers required: reflection plus what is behind the glass. Deepest layer wins.' },
    { slug: 'shadow-play', title: 'Shadow Play', category: 'street',
      brief: 'Shoot shadows as the subject, not the thing casting them. Hard light only. The shadow has to read as a shape with intent.' },
    { slug: 'the-commute', title: 'The Commute', category: 'street',
      brief: 'One frame that says commuting without showing a train or a car. Platform edges, ticket hands, tired shoes. Most universal wins.' },
    { slug: 'street-portrait-no-asking', title: 'Street Portrait, No Asking', category: 'street',
      brief: 'One candid portrait from at least 10 feet away. Subject unaware. Expression has to carry the frame — no backs of heads.' },
    { slug: 'one-block-one-hour', title: 'One Block, One Hour', category: 'street',
      brief: 'Pick one block. You cannot leave it for one hour. Shoot the best frame the block gives you. Both sides pick their own block.' },

    /* ---------- Portrait ---------- */
    { slug: 'window-light-only', title: 'Window Light Only', category: 'portrait',
      brief: 'One portrait lit by a single window. No flash, no reflector. Move the subject, not the light. Best skin and catchlights win.' },
    { slug: 'hands-tell-it', title: 'Hands Tell It', category: 'portrait',
      brief: 'Portrait where the hands do the talking — face optional, hands required. Work hands, nervous hands, gentle hands. Most expressive wins.' },
    { slug: 'the-laugh-between-poses', title: 'The Laugh Between Poses', category: 'portrait',
      brief: 'Shoot a portrait session and submit the frame between the poses — the real laugh, the blink, the exhale. No posed frames count.' },
    { slug: 'profile-in-profile', title: 'Profile in Profile', category: 'portrait',
      brief: 'Strict side profile against a clean background. One light source. The silhouette has to hold the frame on its own.' },
    { slug: 'stranger-60-seconds', title: 'Stranger, 60 Seconds', category: 'portrait',
      brief: 'Ask a stranger for one portrait. You get 60 seconds from yes to last frame. Best connection in a minute wins. No friends, no family.' },
    { slug: 'backlit-halo', title: 'Backlit Halo', category: 'portrait',
      brief: 'Portrait with the sun or a lamp directly behind the subject. Expose for the face, keep the rim. Blown backgrounds allowed, muddy faces are not.' },
    { slug: 'two-people-one-frame', title: 'Two People, One Frame', category: 'portrait',
      brief: 'Two subjects, one frame, real relationship — siblings, couple, rivals. The space between them has to say something. No stiff side-by-side.' },
    { slug: 'the-worker', title: 'The Worker', category: 'portrait',
      brief: 'Portrait of someone mid-job — tools in hand, task unfinished. Environment included, not a headshot. Most truthful work portrait wins.' },
    { slug: 'eyes-closed', title: 'Eyes Closed', category: 'portrait',
      brief: 'Portrait with the subject’s eyes closed — resting, listening, feeling sun. Calm has to read in the frame. No sleeping subjects.' },
    { slug: 'rembrandt-no-studio', title: 'Rembrandt, No Studio', category: 'portrait',
      brief: 'Classic Rembrandt triangle on the cheek, built with household light only — lamp, doorway, window. Triangle must be visible.' },
    { slug: 'self-portrait-no-mirror', title: 'Self-Portrait, No Mirror', category: 'portrait',
      brief: 'Self-portrait without a mirror — timer, remote, or reflection that is not a mirror. You are the subject and the photographer.' },
    { slug: 'generations', title: 'Generations', category: 'portrait',
      brief: 'Two generations in one frame — grandparent and grandchild, parent and kid. Hands or eyes must connect them. Most tender without being staged wins.' },

    /* ---------- Night & Light ---------- */
    { slug: 'neon-portrait', title: 'Neon Portrait', category: 'night-light',
      brief: 'One portrait lit only by neon or a lit sign. Color spill on skin is the point. No flash. Cleanest color separation wins.' },
    { slug: 'gas-station-at-night', title: 'Gas Station at Night', category: 'night-light',
      brief: 'The gas station as a set — pumps, canopy light, one figure or one car. Shoot it like a film still. Most cinematic wins.' },
    { slug: 'light-trails-one-subject', title: 'Light Trails, One Subject', category: 'night-light',
      brief: 'Long exposure with light trails and one sharp subject in frame. Trails must lead the eye to the subject, not past it.' },
    { slug: 'blue-hour-city', title: 'Blue Hour City', category: 'night-light',
      brief: 'Shoot in the 20 minutes after sunset. City lights on, sky still blue. One frame where both exposures balance. No full-dark frames.' },
    { slug: 'single-lamp', title: 'Single Lamp', category: 'night-light',
      brief: 'One lamp is the only light source — streetlamp, desk lamp, porch light. Subject inside its pool of light. Falloff is the picture.' },
    { slug: 'moon-in-frame', title: 'Moon in Frame', category: 'night-light',
      brief: 'The moon must be in the frame with a foreground subject — building, tree, person. Expose so both read. No moon-only shots.' },
    { slug: 'headlight-portrait', title: 'Headlight Portrait', category: 'night-light',
      brief: 'Portrait lit by car headlights only. Subject in the beams, background gone. Dust or breath in the light is a bonus.' },
    { slug: 'window-glow', title: 'Window Glow', category: 'night-light',
      brief: 'Shoot a lit window from outside at night — someone’s life framed in glass. No trespassing, public ground only. Most story wins.' },
    { slug: 'star-trails-over-something', title: 'Star Trails Over Something', category: 'night-light',
      brief: 'Star trails or a star field over a real foreground — roof, tree, road. Foreground must be lit or silhouetted with intent.' },
    { slug: 'fluorescent-green', title: 'Fluorescent Green', category: 'night-light',
      brief: 'Shoot under fluorescent or LED tube light and lean into the green. One subject, ugly light made beautiful. No color correction rescue.' },
    { slug: 'candlelight-only', title: 'Candlelight Only', category: 'night-light',
      brief: 'One candle, one subject, nothing else lit. Expose for the flame side of the face. Noise is fine, mush is not.' },
    { slug: 'rain-at-night', title: 'Rain at Night', category: 'night-light',
      brief: 'Night rain: wet streets, halos around lights, one umbrella or one reflection carrying the frame. Must read as rain, not just dark.' },

    /* ---------- Motion ---------- */
    { slug: 'frozen-at-1-2000', title: 'Frozen at 1/2000', category: 'motion',
      brief: 'Freeze something that never sits still — splash, jump, wings, a thrown object. 1/2000s or faster. Sharpest impossible moment wins.' },
    { slug: 'panning-wheels', title: 'Panning, Wheels', category: 'motion',
      brief: 'Pan with anything on wheels — bike, car, skateboard. Subject sharp, background streaked. 1/60s or slower. Cleanest pan wins.' },
    { slug: 'the-splash', title: 'The Splash', category: 'motion',
      brief: 'Water in motion: a drop, a pour, a shake-off. Freeze it or drag it — your call, but water is the subject. Most sculptural wins.' },
    { slug: 'dancer-no-stage', title: 'Dancer, No Stage', category: 'motion',
      brief: 'Motion of a body in an ordinary place — kitchen, sidewalk, yard. Blur allowed if it reads as movement, not a mistake.' },
    { slug: 'wings', title: 'Wings', category: 'motion',
      brief: 'Birds in flight or takeoff. Eye sharp or it does not count. Pigeons count. Most graceful frame wins.' },
    { slug: 'kids-at-full-speed', title: 'Kids at Full Speed', category: 'motion',
      brief: 'Children moving at full speed — running, spinning, jumping. Freeze or blur, but the energy has to survive the frame. Ask parents first.' },
    { slug: 'traffic-as-water', title: 'Traffic as Water', category: 'motion',
      brief: 'Long exposure traffic from above or street level — cars become rivers of light. One static anchor required. Smoothest flow wins.' },
    { slug: 'the-jump', title: 'The Jump', category: 'motion',
      brief: 'One subject mid-air — off a curb, a bench, a dock. Both feet off the ground or it does not count. Best form wins.' },
    { slug: 'spinning', title: 'Spinning', category: 'motion',
      brief: 'Anything rotating: carousel, fan, dancer, record. Show the rotation in the frame — blur arc or frozen spokes. Most dynamic wins.' },
    { slug: 'sports-one-frame', title: 'Sports, One Frame', category: 'motion',
      brief: 'Any sport, one frame that holds the peak moment — contact, release, finish. No warm-up shots. Peak action or nothing.' },
    { slug: 'wind-made-visible', title: 'Wind Made Visible', category: 'motion',
      brief: 'Shoot the wind by what it moves — flags, hair, trees, smoke. The wind itself is the subject. Most violent or most gentle wins.' },
    { slug: 'slow-shutter-portrait', title: 'Slow Shutter Portrait', category: 'motion',
      brief: 'Portrait at 1/15s or slower: subject holds still, world moves — or the reverse. One of the two must be sharp. Intentional blur only.' },

    /* ---------- Weird & Fun ---------- */
    { slug: 'forced-perspective', title: 'Forced Perspective', category: 'weird-fun',
      brief: 'Classic forced perspective: hold the sun, stand on a hand, shrink a friend. Must work in-camera, no compositing. Funniest illusion wins.' },
    { slug: 'reflections-that-lie', title: 'Reflections That Lie', category: 'weird-fun',
      brief: 'A reflection that creates a false scene — mirror, puddle, chrome. The reflection is the picture, the real thing is the decoy.' },
    { slug: 'tiny-world', title: 'Tiny World', category: 'weird-fun',
      brief: 'Make something small look monumental — a toy, a bug, a chess piece shot like a landmark. Low angle required. Most convincing scale wins.' },
    { slug: 'upside-down', title: 'Upside Down', category: 'weird-fun',
      brief: 'Shoot a scene that reads better flipped. Submit it flipped. The frame has to work both ways or only upside down. Most disorienting wins.' },
    { slug: 'face-in-the-wild', title: 'Face in the Wild', category: 'weird-fun',
      brief: 'Find a face in an object — outlet, car front, tree knot, building. Pareidolia only, no drawing faces on. Most uncanny wins.' },
    { slug: 'color-match', title: 'Color Match', category: 'weird-fun',
      brief: 'Subject wearing or holding the exact color of the background behind them. Camouflage by color. Closest match wins.' },
    { slug: 'the-odd-one-out', title: 'The Odd One Out', category: 'weird-fun',
      brief: 'A row or group of matching things with one that breaks the pattern. The break is the subject. Most satisfying wrong note wins.' },
    { slug: 'shadow-selfie', title: 'Shadow Selfie', category: 'weird-fun',
      brief: 'Your shadow is the subject — long, warped, or interacting with the scene. No part of your actual body in frame.' },
    { slug: 'food-as-landscape', title: 'Food as Landscape', category: 'weird-fun',
      brief: 'Food shot like terrain — broccoli forest, sauce river, bread mountains. Macro or close. Most convincing landscape wins.' },
    { slug: 'pet-as-person', title: 'Pet as Person', category: 'weird-fun',
      brief: 'A pet caught mid-human-moment — judging you, waiting, working. No cute-for-cute’s-sake. Most personality wins.' },
    { slug: 'mirror-world', title: 'Mirror World', category: 'weird-fun',
      brief: 'Use a mirror to build a scene that does not exist — split face, doubled room, impossible doorway. In-camera only.' },
    { slug: 'one-color-only', title: 'One Color Only', category: 'weird-fun',
      brief: 'Frame dominated by a single color — at least 80% of the frame. Found, not staged with props you brought. Most total wins.' },

    /* ---------- Technical ---------- */
    { slug: 'f-1-8-or-wider', title: 'f/1.8 or Wider', category: 'technical',
      brief: 'Shoot wide open — f/1.8 or faster. One subject in focus, everything else gone. Focus must land on the eye or the key detail.' },
    { slug: 'everything-sharp', title: 'Everything Sharp', category: 'technical',
      brief: 'f/11 or smaller, front to back sharp. Landscape, architecture, or still life. Hyperfocal discipline — nearest and farthest both crisp.' },
    { slug: 'high-iso-on-purpose', title: 'High ISO, On Purpose', category: 'technical',
      brief: 'ISO 6400 or higher, shot deliberately — night, interior, stage. Grain is texture, not failure. Cleanest high-ISO frame wins.' },
    { slug: 'expose-for-the-highlights', title: 'Expose for the Highlights', category: 'technical',
      brief: 'Expose so the brightest part holds detail and let the shadows go black. Silhouette or near-silhouette. No clipped sky rescues.' },
    { slug: 'expose-for-the-shadows', title: 'Expose for the Shadows', category: 'technical',
      brief: 'Expose for the darkest part of the scene and let the highlights blow. Backlit interior or doorway. Shadow detail must survive.' },
    { slug: 'one-lens-one-focal-length', title: 'One Lens, One Focal Length', category: 'technical',
      brief: 'Pick one focal length and lock it for the whole duel — tape the zoom ring if you have to. One frame that proves the constraint helped.' },
    { slug: 'manual-focus-only', title: 'Manual Focus Only', category: 'technical',
      brief: 'Autofocus off for the entire duel. Moving subject preferred. The frame must be critically sharp where it counts. Peaking allowed.' },
    { slug: 'shoot-the-histogram', title: 'Shoot the Histogram', category: 'technical',
      brief: 'Expose so the histogram touches both walls without clipping either — full tonal range in one frame. No HDR merging.' },
    { slug: 'white-balance-as-a-choice', title: 'White Balance as a Choice', category: 'technical',
      brief: 'Deliberately wrong white balance for mood — tungsten in daylight, daylight under tungsten. The wrongness must look intentional.' },
    { slug: 'metering-modes', title: 'Metering Modes', category: 'technical',
      brief: 'Same scene, spot metering on the brightest or darkest point only. Submit the frame the meter tried to ruin — and you saved.' },
    { slug: 'long-exposure-daytime', title: 'Long Exposure, Daytime', category: 'technical',
      brief: 'Daytime long exposure — ND filter or smallest aperture. Water, clouds, or crowds turned to silk. No night shots.' },
    { slug: 'shoot-through-glass', title: 'Shoot Through Glass', category: 'technical',
      brief: 'Shoot through glass — window, windshield, display case — and make the glass part of the picture: reflections, smudges, frames within frames.' },

    /* ---------- Story ---------- */
    { slug: 'before-and-after-one-frame', title: 'Before and After, One Frame', category: 'story',
      brief: 'One frame that contains a before and an after — the mess and the clean, the closed and the open. Both states visible. No diptychs.' },
    { slug: 'the-empty-chair', title: 'The Empty Chair', category: 'story',
      brief: 'An empty seat that says someone is missing — table, porch, bench. The absence is the subject. Most felt absence wins.' },
    { slug: 'hands-at-work', title: 'Hands at Work', category: 'story',
      brief: 'Hands doing a real task — fixing, making, cooking, writing. No faces. The task must be mid-action, not posed. Most skilled hands win.' },
    { slug: 'the-last-one', title: 'The Last One', category: 'story',
      brief: 'The last of something — last slice, last light, last bus, last page. One frame that knows it is the end. Most final wins.' },
    { slug: 'a-door', title: 'A Door', category: 'story',
      brief: 'One door as the whole story — open, closed, ajar, locked. What is on the other side matters more than the door. Most suggestive wins.' },
    { slug: 'what-the-room-says', title: 'What the Room Says', category: 'story',
      brief: 'A room with nobody in it that describes its owner. No people. Every object is evidence. Most readable life wins.' },
    { slug: 'the-handoff', title: 'The Handoff', category: 'story',
      brief: 'Something passing between two people — money, keys, a tool, a child. The moment of transfer, hands meeting. No posed exchanges.' },
    { slug: 'weather-coming', title: 'Weather Coming', category: 'story',
      brief: 'The moment before weather hits — dark sky over bright ground, first drops, wind picking up. Tension required. Most ominous wins.' },
    { slug: 'traces', title: 'Traces', category: 'story',
      brief: 'Evidence someone was here — footprints, a warm seat, steam over a cup, chalk marks. The person is gone. Most readable trace wins.' },
    { slug: 'two-worlds', title: 'Two Worlds', category: 'story',
      brief: 'One frame split between two worlds — inside/outside, old/new, rich/poor, land/water. The divide must be visible. Sharpest contrast wins.' },
    { slug: 'the-ritual', title: 'The Ritual', category: 'story',
      brief: 'A daily ritual shot with respect — coffee, prayer, warm-up, closing up shop. Mid-ritual, not staged. Most reverent wins.' },
    { slug: 'beginnings', title: 'Beginnings', category: 'story',
      brief: 'Something starting — first step, first light, ignition, a seedling, a starting line. The frame has to feel like a first moment.' },

    /* ---------- Home & Everyday ---------- */
    { slug: 'kitchen-light', title: 'Kitchen Light', category: 'home-everyday',
      brief: 'One frame in a kitchen lit only by what the kitchen gives you — window, fridge light, stove glow. Food optional, honesty required.' },
    { slug: 'the-fridge-door', title: 'The Fridge Door', category: 'home-everyday',
      brief: 'Shoot the inside of an open fridge like a portrait — lit shelves, real contents. No staging the groceries. Most truthful fridge wins.' },
    { slug: 'morning-ritual', title: 'Morning Ritual', category: 'home-everyday',
      brief: 'The first hour of someone’s day — coffee steam, unmade bed, first light through blinds. Shot before 9 AM. Most honest morning wins.' },
    { slug: 'stairs', title: 'Stairs', category: 'home-everyday',
      brief: 'Staircase as subject — looking up, down, or across. Geometry plus one human trace. Most sculptural wins.' },
    { slug: 'laundry-day', title: 'Laundry Day', category: 'home-everyday',
      brief: 'Laundry as landscape — lines, piles, folded stacks, a single sock. Ordinary made graphic. Most satisfying arrangement wins.' },
    { slug: 'the-window-seat', title: 'The Window Seat', category: 'home-everyday',
      brief: 'Shoot from or of the best seat in the house — the one by the window. View included or implied. Most inviting wins.' },
    { slug: 'tools-of-the-trade', title: 'Tools of the Trade', category: 'home-everyday',
      brief: 'Flat lay or still life of the tools someone actually uses — worn, not catalog-clean. Arrangement is yours. Most honest kit wins.' },
    { slug: 'houseplant-portrait', title: 'Houseplant Portrait', category: 'home-everyday',
      brief: 'One houseplant shot like a portrait subject — its best angle, its light. No garden centers. Most characterful plant wins.' },
    { slug: 'nightstand', title: 'Nightstand', category: 'home-everyday',
      brief: 'One nightstand, exactly as found — book, glass, charger, alarm. Nothing moved. The arrangement tells the story. Most revealing wins.' },
    { slug: 'backyard-safari', title: 'Backyard Safari', category: 'home-everyday',
      brief: 'Wildlife within 50 feet of a back door — birds, bugs, squirrels, the neighbor’s cat. Telephoto or patience. Most wild wins.' },
    { slug: 'the-garage', title: 'The Garage', category: 'home-everyday',
      brief: 'One frame inside a garage or shed — tools, projects, stored lives. Available light only. Most layered wins.' },
    { slug: 'sink-still-life', title: 'Sink Still Life', category: 'home-everyday',
      brief: 'The kitchen sink as still life — dishes, sponge, faucet drip. Shoot it like it matters. Most painterly ordinary wins.' }
  ];

  function bySlug(slug) {
    if (!slug) return null;
    for (var i = 0; i < LIST.length; i++) {
      if (LIST[i].slug === slug) return LIST[i];
    }
    return null;
  }

  function normText(s) {
    return String(s == null ? '' : s).trim().toLowerCase();
  }

  /* A duel carries theme+brief as plain strings. It maps back to a
     library slug only on an exact title+brief match — an edited brief
     is a custom theme and shares as query params instead. */
  function findByTheme(theme, brief) {
    var t = normText(theme), b = normText(brief);
    if (!t) return null;
    for (var i = 0; i < LIST.length; i++) {
      if (normText(LIST[i].title) === t && normText(LIST[i].brief) === b) return LIST[i];
    }
    return null;
  }

  function shareUrlFor(theme, brief) {
    var origin = (window.location && window.location.origin) || 'https://camerasdecoded.com';
    var hit = findByTheme(theme, brief);
    if (hit) return origin + '/profile.html?challenge=open&theme=' + encodeURIComponent(hit.slug);
    return origin + '/profile.html?challenge=open' +
      '&themeText=' + encodeURIComponent(String(theme || '').slice(0, 60)) +
      '&themeBrief=' + encodeURIComponent(String(brief || '').slice(0, 240));
  }

  function runUrl(theme, brief) { return shareUrlFor(theme, brief); }

  function shareTheme(theme, brief, onCopied) {
    var url = shareUrlFor(theme, brief);
    var text = 'Duel theme: ' + (theme || '') + (brief ? ' — ' + brief : '') + ' Run it on Cameras Decoded.';
    if (navigator.share) {
      navigator.share({ title: 'Duel theme — Cameras Decoded', text: text, url: url }).catch(function () {});
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { if (onCopied) onCopied(url); }).catch(function () {});
    }
    return url;
  }

  window.CDDuelThemes = {
    list: LIST,
    categories: CATEGORIES,
    bySlug: bySlug,
    findByTheme: findByTheme,
    shareUrlFor: shareUrlFor,
    runUrl: runUrl,
    shareTheme: shareTheme
  };
})();

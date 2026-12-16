'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const options = require('./product-options');
const products = require('./public/product-storefront');

// The reviewed snapshot is indexed by kit ID, independent of display order.
// A changed name or option should trigger review before any prices are published.
const names = [
  'Tournesol à la fenêtre', 'Maisons colorées', 'Chien et chat', 'Chien adorable', 'Un chien mélancolique',
  'Échinacées', 'Femme et pivoine', 'Femme en or', 'Tulipes', 'Champ de tournesols',
  'Pivoine blanche', 'Fleurs abstraites', 'Cosmos blancs', 'Tulipes dans le vase', 'Petits tournesols',
  'Fleurs colorées', 'Bouquet en couleurs', 'Femme en vert', 'Mignon', 'Appareil photo vintage',
  'Tout en mauve', 'Vase doré', 'Entouré de fleurs', 'Élégance florale', 'Fleur de sérénité',
  'Perdue dans les coquelicots', 'Douceur florale', 'Été doré', 'Danse en couleurs', 'Tour Eiffel',
  'En plein amour', 'Voile dorée', 'Arbre de citron', 'Un verre de cocktail', 'Femme florale',
  'Un coin de bonheur', 'Deux oiseaux en fleurs', 'Pour toi', 'Soirée à Lisbonne', 'Le charme de la rue',
  'Belle vue', 'Ruelle ensoleillée', 'Douceur gourmande', 'Charme', 'Plaisirs du vin',
  'Pause Café', 'Un verre de vin', 'Délices fruités', 'Petit automne', 'En automne',
  'En Italie', 'Seul dans la nature', 'Vers la mer', 'Hiver', 'Sapin de Noël',
  'Hiver en forêt', 'Noël sous la neige', 'Bonhomme d’hiver', 'Nuit de Noël', 'Matin sur le balcon',
  'Été en Grèce', 'Matin bleu en Grèce', 'Bouquet violet', 'À deux', 'Sous les étoiles',
  'Noël coloré', 'Village enchanté', 'Coucher de soleil', 'Amis de neige', 'Petit renne',
  'Porte de Noël', 'Lutin de Noël', 'Le chien heureux', 'Un chien à Paris', 'Le camion de Noël',
  'Refuge d’hiver', 'Rêves de Noël', 'Cardinal d’hiver', 'Mésange', 'Douceur d’hiver',
  'Éclat de Noël', 'Lumières d’hiver', 'Café d’hiver', 'Chaton', 'Minou de Noël',
  'Amis inséparables', 'Renard heureux', 'Singe en fête', 'Petit Picot', 'Petit gourmand',
  'Danse du papillon', 'Famille girafe', 'Zèbre rigolo', 'Petit roux', 'Petit Rose',
  'Minou au jardin', 'Girafe fleurie', 'Panda', 'Minou stylé', 'Petite Meuh',
  'Délices colorés', 'Jardin fleuri', 'Les petits minous', 'Éclat floral', 'Horizons',
  'Délices glacés', 'Cactus en fête', 'Amour éternel', 'Duo amoureux', 'Paris flamboyant',
  'Grenades', 'Corgi', 'Fruits en folie'
];
const duos = new Set([64, 65]);
const minis = new Set([101, 102, 103, 104, 105, 106, 107, 113]);
const missing = new Set([69, 75, 78, 79, 82, 84, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
const supplies = [
  ['acrylic', 'Peintures acryliques', 'Acrylic paints'],
  ['brushes', 'Pinceaux', 'Paintbrushes']
];
const standard = [
  ['canvas', 'Toile à peindre', 'Painting canvas'], ...supplies,
  ['palette', 'Palette', 'Palette'],
  ['stick', 'Bâtonnet de mélange', 'Mixing stick'],
  ['apron', 'Tablier jetable', 'Disposable apron'],
  ['pencil', 'Crayon', 'Pencil'],
  ['carbon', 'Papier carbone', 'Carbon paper'],
  ['reference', 'Image de référence', 'Reference image'],
  ['guide', 'Instructions', 'Instructions']
];
const mini = [['mini-canvases', 'Quatre toiles de 5 × 7 po', 'Four 5 × 7 inch canvases'], ...supplies];
const descriptions = {
  68: [
    'Peignez les reflets orangés du soleil sur le lac, puis illuminez les fenêtres du chalet enneigé. Au premier plan, quelques baies rouges se détachent des branches sombres.',
    'Sweep warm orange reflections across the lake, then light up the windows of the snow-covered cottage. Add a few red berries to the dark branches in the foreground.'
  ],
  71: [
    'Donnez à cette entrée de Noël une porte jaune vif. Encadrez-la de branches de sapin et de boucles rouges, puis déposez un peu de neige sur les marches.',
    'Paint the front door a sunny yellow and frame it with evergreens and red bows. Finish with a dusting of snow on the steps.'
  ],
  72: [
    'Peignez un lutin parmi les sapins enneigés. Dessinez la courbe de son grand bonnet rouge, puis donnez du volume à sa barbe blanche avec de fins coups de pinceau.',
    'Paint a little Christmas gnome among snowy firs. Follow the curl of his tall red hat, then use fine brushstrokes to give his white beard a fluffy texture.'
  ],
  76: [
    'Fondez le rose, le violet et l’orange dans le ciel du soir. Ajoutez les silhouettes des sapins et tracez dans la neige un sentier qui mène à la porte illuminée du chalet.',
    'Blend pink, violet and orange across the evening sky. Paint the fir trees in silhouette and follow a snowy path to the glowing cabin door.'
  ],
  77: [
    'Un chiot dort au pied du sapin sur une couverture à carreaux rouges et crème. Travaillez son pelage par petites touches pour le faire ressortir sur les lignes du tissu.',
    'A puppy sleeps beside the Christmas tree on a red and cream checked blanket. Use short strokes for the soft fur against the crisp lines of the checks.'
  ],
  80: [
    'Sur le rebord de la fenêtre, peignez une tasse verte garnie de crème fouettée, des baies rouges et une pomme de pin. Ajoutez un léger filet de vapeur devant le paysage enneigé.',
    'Paint a green mug topped with whipped cream, red berries and a pine cone on the windowsill. Add a wisp of steam against the snowy view outside.'
  ],
  81: [
    'Suspendez trois boules de Noël à une branche de sapin avec des rubans rouges. Variez les motifs floraux en vert, rouge et crème, puis ajoutez un point de lumière sur chaque boule.',
    'Hang three ornaments from a fir branch with red ribbons. Vary the floral patterns in green, red and cream, then add a small highlight to make each ornament shine.'
  ]
};

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

function priceSingle(db, kit, id, counts) {
  const resolved = options.resolveKit(db, kit);
  const sizes = products.variants(resolved);
  const formats = sizes.map(products.canvasFormat).sort().join(',');
  const smallOnly = id === 3 || id === 85;
  const base = smallOnly ? 19.95 : [66, 83].includes(id) ? 19.99 : 19.98;
  check(Number(kit.price) === base && formats === (smallOnly ? '9x12' : '11x14,9x12'), 'size/base #' + id);
  const [easel] = options.easels(resolved);
  check(resolved.addOns?.length === 1 && easel && easel.active !== false &&
    [0, 7, 8].includes(easel.priceDelta), 'easel #' + id);

  // Keep choice IDs, defaults and tracing rules. Only override a linked field if its price changed.
  function replaceChoice(field, choice, delta) {
    kit[field] = resolved[field].map(row => row.id === choice.id ? { ...row, priceDelta:delta } : row);
    if (kit.optionTemplateId) kit.optionOverrides = [...new Set([...(kit.optionOverrides || []), field])];
  }
  for (const size of sizes) {
    const large = products.canvasFormat(size) === '11x14';
    check(size.priceDelta === (large && ![68, 71].includes(id) ? 5 : 0), 'size delta #' + id);
    if (large && size.priceDelta === 0) {
      replaceChoice('sizeOptions', size, 5);
      counts.large++;
    }
  }
  if (easel.priceDelta !== 8) {
    replaceChoice('addOns', easel, 8);
    counts.easels++;
  }
  if (base !== 19.98) counts.base++;
  kit.price = 19.98;
  counts.singles++;
}

function migrate(db, file, serviceId) {
  if (serviceId !== 'srv-d6mssecr85hc73db95f0' || db.kitCatalog20261216) return;
  check(db.kits.length === names.length && new Set(db.kits.map(k => Number(k.id))).size === names.length, 'catalog size');
  const counts = { singles:0, base:0, large:0, easels:0, contents:0, descriptions:0, untracked:0 };
  const kits = db.kits.map(original => {
    const id = Number(original.id);
    check(names[id - 1] && original.name.trim().normalize('NFC').replace(/'/g, '’') === names[id - 1], 'identity #' + id);
    const kit = { ...original, stockQty:null, trackInventory:false };
    if (original.stockQty != null && original.stockQty !== '' && Number(original.stockQty) <= 0) kit.inStock = false;
    counts.untracked++;
    if (!duos.has(id) && !minis.has(id)) priceSingle(db, kit, id, counts);
    if ((minis.has(id) || missing.has(id)) && !products.inclusions(original).length && !original.includedItems?.length) {
      kit.includedItems = (minis.has(id) ? mini : standard).map(([id, fr, en]) => ({id, fr, en}));
      counts.contents++;
    }
    const en = original.translations?.en || {};
    if (descriptions[id] && !original.description?.trim() && !en.description?.trim()) {
      const [description, english] = descriptions[id];
      kit.description = description;
      kit.translations = { ...original.translations, en:{ ...en, description:english } };
      counts.descriptions++;
    }
    return kit;
  });

  // No changes to the live object until the complete plan and its private recovery copy are verified.
  const backup = file + '.kits-before-20261216-' + randomUUID() + '.bak';
  const json = JSON.stringify({ kits:db.kits, productTemplates:db.productTemplates });
  fs.writeFileSync(backup, json, {flag:'wx', mode:0o600, flush:true});
  check(fs.readFileSync(backup, 'utf8') === json, 'catalog backup');
  db.kits = kits;
  db.kitCatalog20261216 = true;
  return counts;
}

module.exports = { migrate, names };

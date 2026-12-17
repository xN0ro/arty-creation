'use strict';

const GENERIC_DESCRIPTION = 'Kit de peinture créative à tracer et à peindre';
const GENERIC_ENGLISH = new Set([
  'Creative Trace-and-Paint Kit',
  'Creative paintng kit-Trace and Paint'
]);

const ARTWORK_COPY = {
  'Ruelle ensoleillée': {
    fr: ['Peignez une ruelle au soleil, avec ses façades ocre, ses fleurs et une petite voiture orange. Jouez avec les ombres et les couleurs chaudes de la scène.', 'Voiture orange dans une ruelle ensoleillée bordée de fleurs'],
    en: ['Paint a sunlit alley with ochre buildings, flowers and a little orange car. Play with the shadows and warm colours of the scene.', 'Orange car in a sunlit alley lined with flowers']
  },
  'Tournesol à la fenêtre': {
    fr: ['Peignez un tournesol en pot devant une fenêtre bleue. Ajoutez des reflets sur le pot et jouez avec les contrastes entre le bleu et le jaune.', 'Tournesol jaune en pot devant une fenêtre bleue'],
    en: ['Paint a potted sunflower against a blue window. Add highlights to the pot and play with the contrast between blue and yellow.', 'Yellow sunflower in a pot beside a blue window']
  },
  'Nuit de Noël': {
    fr: ['Un sapin illuminé et une chapelle dans la neige. Faites ressortir les lumières de Noël sur le bleu de la nuit.', 'Sapin de Noël illuminé et chapelle dans la neige'],
    en: ['Paint a glowing Christmas tree and a chapel on a snowy night. Make the Christmas lights stand out against the deep blue sky.', 'Lit Christmas tree and chapel in the snow']
  },
  'Pivoine blanche': {
    fr: ['Peignez un bouquet de pivoines blanches sur un fond vert. Ajoutez de légères ombres entre les pétales pour donner du volume aux fleurs.', 'Bouquet de pivoines blanches dans un vase sur fond vert'],
    en: ['Paint a vase of white peonies against a soft green background. Use soft shadows between the petals to give the flowers depth.', 'White peonies in a vase against a green background']
  },
  'Été doré': {
    fr: ['Tracez le profil d’une femme au chapeau de paille, puis peignez son bouquet de marguerites et les tons dorés de la scène.', 'Femme au chapeau de paille tenant un bouquet de marguerites'],
    en: ['Trace the profile of a woman in a straw hat, then paint her bunch of daisies and the warm gold tones around her.', 'Woman in a straw hat holding a bunch of daisies']
  },
  'Fleurs abstraites': {
    fr: ['Un vase orange, des fleurs éclatantes et des touches de violet. Variez la forme et la couleur des fleurs pour créer votre propre bouquet.', 'Bouquet abstrait multicolore dans un vase orange'],
    en: ['An orange vase, bright flowers and a splash of purple. Vary the shapes and colours of the flowers to create your own bouquet.', 'Colourful abstract bouquet in an orange vase']
  },
  'Matin bleu en Grèce': {
    fr: ['Peignez une terrasse au soleil, avec une porte bleue, des bougainvilliers et la mer au loin. Reprenez le bleu de la mer dans les ombres de la terrasse.', 'Terrasse grecque avec une porte bleue, des fleurs et la mer'],
    en: ['Paint a sunlit terrace with a blue door, bougainvillea and the sea beyond. Echo the blue of the sea in the shadows on the terrace.', 'Greek terrace with a blue door, flowers and a sea view']
  }
};

function withArtworkCopy(product) {
  if (!Object.hasOwn(ARTWORK_COPY, product.name)) return product;
  const { fr, en } = ARTWORK_COPY[product.name];
  const english = product.translations?.en || {};
  const useDefaultCopy = product.description?.trim() === GENERIC_DESCRIPTION;
  return {
    ...product,
    description: useDefaultCopy ? fr[0] : product.description,
    imageAlt: product.imageAlt || fr[1],
    translations: {
      ...product.translations,
      en: {
        ...english,
        ...(useDefaultCopy && (!english.description || GENERIC_ENGLISH.has(english.description.trim())) ? { description:en[0] } : {}),
        imageAlt: english.imageAlt || (product.imageAlt ? '' : en[1])
      }
    }
  };
}

// Suppress unverified kit video promises in public responses only. Keep the
// original editor rows and the independent published lesson library intact.
function withCatalogCopy(kit) {
  const product = withArtworkCopy(kit);
  // The kit API has already normalized both legacy and current rows here.
  // The lesson index also reads raw records, which may have no such rows.
  if (!Array.isArray(product.includedItems)) return product;
  const clean = value => typeof value !== 'string' ? value : value
    .replace(/(?:^|,\s*)(?:tutoriel vid(?:éo)?|video tutorial)(?=\.|,|$)/gi, '')
    .replace(/^\s*\.\s*$/, '').trim();
  const cleanList = list => Array.isArray(list) ? list.map(clean).filter(Boolean) : clean(list);
  const result = { ...product };
  if (product.includes) result.includes = cleanList(product.includes);
  const en = product.translations?.en;
  if (en?.includes) {
    result.translations = { ...product.translations, en:{ ...en, includes:cleanList(en.includes) } };
  }
  result.includedItems = (product.includedItems || [])
    .filter(item => item.id !== 'video')
    .map(item => ({ ...item, fr:clean(item.fr), en:clean(item.en) }))
    .filter(item => item.fr && item.en);
  if (product.productFacts?.tutorialLanguages) {
    result.productFacts = { ...product.productFacts, tutorialLanguages:[] };
  }
  return result;
}

module.exports = { withCatalogCopy };

'use strict';
// Fixed public starting rates, not binding checkout prices.
const offerings=[
  {
    "id": "individual-canvas",
    "title": "Peinture individuelle sur toile",
    "description": "",
    "price": 30,
    "priceUnit": "person",
    "minimumParticipants": 6,
    "icon": "canvas",
    "durationHours": 2,
    "sortOrder": 0,
    "published": true,
    "includes": [
      "Formats : 9 × 12 po, 11 × 14 po et 12 × 16 po",
      "Toile déjà tracée",
      "Tout le matériel est inclus",
      "Thématique choisie sur mesure en collaboration avec vous ou à partir de notre catalogue"
    ],
    "translations": {
      "en": {
        "title": "Individual canvas painting",
        "description": "",
        "includes": [
          "Sizes: 9 × 12 in, 11 × 14 in and 12 × 16 in",
          "Pre-traced canvas",
          "All materials are included",
          "Custom theme chosen together with you, or selected from our catalogue"
        ]
      }
    }
  },
  {
    "id": "collaborative-canvas",
    "title": "Grande toile collaborative",
    "description": "",
    "price": 150,
    "priceUnit": "group",
    "minimumParticipants": null,
    "icon": "collaborative",
    "durationHours": 2,
    "sortOrder": 1,
    "published": true,
    "includes": [
      "Formats : 24 × 30 po et 24 × 36 po",
      "Toile déjà tracée",
      "Un grand chevalet est fourni",
      "Tout le matériel est inclus",
      "Thématique choisie sur mesure en collaboration avec vous ou à partir de notre catalogue"
    ],
    "translations": {
      "en": {
        "title": "Large collaborative canvas",
        "description": "",
        "includes": [
          "Sizes: 24 × 30 in and 24 × 36 in",
          "Pre-traced canvas",
          "Large easel provided",
          "All materials are included",
          "Custom theme chosen together with you, or selected from our catalogue"
        ]
      }
    }
  },
  {
    "id": "wood-painting",
    "title": "Peinture et décoration sur bois",
    "description": "",
    "price": 30,
    "priceUnit": "person",
    "minimumParticipants": 6,
    "icon": "wood",
    "durationHours": 2,
    "sortOrder": 2,
    "published": true,
    "includes": [
      "Cadres en bois, petits coffrets et planches rondes",
      "Tout le matériel est inclus",
      "Thématique choisie sur mesure en collaboration avec vous ou à partir de notre catalogue"
    ],
    "translations": {
      "en": {
        "title": "Wood painting and decorating",
        "description": "",
        "includes": [
          "Wooden frames, small boxes and round boards",
          "All materials are included",
          "Custom theme chosen together with you, or selected from our catalogue"
        ]
      }
    }
  },
  {
    "id": "fabric-accessories",
    "title": "Peinture sur tissu et accessoires",
    "description": "",
    "price": 30,
    "priceUnit": "person",
    "minimumParticipants": 6,
    "icon": "fabric",
    "durationHours": 2,
    "sortOrder": 3,
    "published": true,
    "facilitatedPrice": 35,
    "includes": [
      "Sacs, tabliers et casquettes",
      "Tout le matériel est inclus",
      "Thématique choisie sur mesure en collaboration avec vous ou à partir de notre catalogue"
    ],
    "translations": {
      "en": {
        "title": "Fabric and accessory painting",
        "description": "",
        "includes": [
          "Bags, aprons and caps",
          "All materials are included",
          "Custom theme chosen together with you, or selected from our catalogue"
        ]
      }
    }
  },
  {
    "id": "floral-boxes",
    "title": "Peinture et décoration de boîtes fleuries",
    "description": "",
    "price": 39,
    "priceUnit": "person",
    "minimumParticipants": 6,
    "icon": "flowers",
    "durationHours": 2,
    "sortOrder": 4,
    "published": true,
    "includes": [
      "Boîtes peintes et décorées avec des fleurs séchées et artificielles",
      "Tout le matériel est inclus",
      "Thématique choisie sur mesure en collaboration avec vous ou à partir de notre catalogue"
    ],
    "translations": {
      "en": {
        "title": "Floral box painting and decorating",
        "description": "",
        "includes": [
          "Boxes painted and decorated with dried and artificial flowers",
          "All materials are included",
          "Custom theme chosen together with you, or selected from our catalogue"
        ]
      }
    }
  }
];
function list(){return structuredClone(offerings);}
function find(id){const row=offerings.find(item=>item.id===id);return row?structuredClone(row):null;}
module.exports={list,find};

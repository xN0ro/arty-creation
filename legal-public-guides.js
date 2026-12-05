'use strict';

const guides={
  "shipping": {
    "title": [
      "Livraison et suivi",
      "Shipping and delivery"
    ],
    "sections": [
      [
        "Destinations et frais",
        "Destinations and charges",
        "Les kits admissibles sont livrés au Canada. Vérifiez les frais et l’admissibilité à la livraison gratuite dans le récapitulatif. Le calcul tient compte du panier, des rabais et de la destination.",
        "Eligible kits ship within Canada. Check the order summary for charges and free-shipping eligibility. The calculation uses your cart, discounts and destination."
      ],
      [
        "Adresse et suivi",
        "Address and tracking",
        "Inscrivez toute information utile, y compris le numéro d’unité et le code postal. Utilisez votre référence pour demander une correction d’adresse ou poser une question sur le colis. Les billets d’atelier sont transmis par courriel.",
        "Include details such as your unit number and postal code. Use your order reference to ask for an address correction or delivery update. Workshop tickets are sent by email."
      ],
      [
        "Retard, perte ou dommage",
        "Delay, loss or damage",
        "Indiquez la référence, le suivi s’il est disponible et les articles concernés. Décrivez le problème et conservez l’emballage s’il est sécuritaire de le faire.",
        "Provide the reference, tracking if available and affected items. Describe the problem and keep the packaging if it is safe to do so."
      ]
    ]
  },
  "returns": {
    "title": [
      "Retours et problèmes de commande",
      "Returns and order issues"
    ],
    "sections": [
      [
        "Retour ou remboursement",
        "Returns and refunds",
        "Utilisez le formulaire ci-dessous et indiquez votre référence, les articles concernés et le motif. Conservez votre confirmation et les échanges concernant votre demande.",
        "Use the form below and include your reference, the items affected and the reason. Keep your confirmation and correspondence about the request."
      ],
      [
        "Produit endommagé, incorrect ou incomplet",
        "Damaged, wrong or incomplete item",
        "Décrivez ce qui diffère de votre commande. Les photos du produit ou de l’emballage peuvent nous aider. Les garanties légales applicables s’étendent aussi aux articles personnalisés lorsque les conditions de la garantie sont réunies.",
        "Describe what differs from your order. Photos of the item or packaging can help. Applicable statutory warranties also cover personalized goods when the warranty conditions are met."
      ],
      [
        "Commande ou activité à annuler",
        "Cancelling an order or activity",
        "Pour une commande, demandez de l’aide avec la référence de l’achat. Pour une activité, utilisez le formulaire d’annulation d’événement et indiquez la date. Conservez une copie de toute demande d’annulation.",
        "For an order, contact us with the purchase reference. For an activity, use the event cancellation form and provide the date. Keep a copy of any cancellation request."
      ]
    ]
  },
  "publicEvents": {
    "title": [
      "Ateliers publics et billets",
      "Public workshops and tickets"
    ],
    "sections": [
      [
        "Réserver et présenter votre billet",
        "Booking and using a ticket",
        "La fiche de l’atelier indique la date, l’heure et le lieu. Le billet est envoyé au courriel utilisé lors de la réservation après confirmation du paiement. Présentez le code d’entrée et évitez de le publier.",
        "The workshop listing shows the date, time and location. The ticket is sent to the email used at booking after payment is confirmed. Present the admission code and avoid posting it publicly."
      ],
      [
        "Accessibilité et participation",
        "Accessibility and attendance",
        "Consultez les renseignements propres à l’atelier. Communiquez avec l’équipe au sujet de l’accessibilité, du matériel ou de la participation d’un enfant. Suivez les consignes de l’animateur et du lieu.",
        "Check the details for your workshop. Contact the team about accessibility, supplies or a child’s participation. Follow the facilitator’s and venue’s instructions."
      ],
      [
        "Modifications ou annulation",
        "Changes or cancellation",
        "Transmettez le nom de l’atelier, la date et la référence pour une question sur une substitution, un changement ou une annulation. Vérifiez vos courriels de réservation pour les messages concernant un changement à l’activité.",
        "Include the workshop name, date and reference when asking about a substitution, change or cancellation. Check your booking emails for messages about changes to the activity."
      ]
    ]
  },
  "privateEvents": {
    "title": [
      "Préparer un événement privé ou d’entreprise",
      "Planning a private or corporate event"
    ],
    "sections": [
      [
        "Format et services",
        "Format and services",
        "Arty propose des projets sur devis. Indiquez le lieu, le nombre de participants et le format souhaité. Le devis précise les kits, la personnalisation, l’animation éventuelle et les services convenus.",
        "Arty prepares proposals for private bookings. Provide the venue, group size and preferred format. Your proposal identifies the kits, personalization, any facilitation and agreed services."
      ],
      [
        "Devis, révisions et paiement",
        "Proposals, revisions and payment",
        "Vérifiez la révision, l’horaire, les quantités, les frais et les conditions inscrites au devis. Les étapes d’acceptation, de paiement et de confirmation sont indiquées séparément. Utilisez le lien reçu pour la révision concernée.",
        "Check the revision, schedule, quantities, charges and conditions shown in the proposal. Acceptance, payment and confirmation are shown separately. Use the link for the relevant revision."
      ],
      [
        "Changement ou annulation",
        "Changes or cancellation",
        "Si l’horaire, le lieu ou l’effectif change, communiquez avec l’équipe avec votre référence. Pour une annulation, utilisez le formulaire ci-dessous et conservez votre entente.",
        "If the schedule, venue or attendance changes, contact the team with your reference. For a cancellation, use the form below and keep your agreement."
      ]
    ]
  },
  "cookies": {
    "title": [
      "Témoins et préférences",
      "Cookies and privacy choices"
    ],
    "sections": [
      [
        "Fonctions du site",
        "Site features",
        "Le panier, la langue et les préférences utilisent le stockage du navigateur. La connexion et le paiement utilisent les mécanismes nécessaires aux fonctions demandées. Un brouillon du Studio peut demeurer dans le navigateur.",
        "The cart, language and preferences use browser storage. Sign-in and payment use the mechanisms needed for the features you request. A Studio draft can remain in the browser."
      ],
      [
        "Mesure et publicité facultatives",
        "Optional analytics and advertising",
        "Arty utilise des catégories distinctes pour la mesure et la publicité. Google Analytics et Meta dépendent des choix correspondants. Ouvrez les préférences de confidentialité pour accepter, refuser ou retirer ces choix. Le panier et le paiement restent accessibles après un refus.",
        "Arty has separate categories for analytics and advertising. Google Analytics and Meta depend on the corresponding choices. Open Privacy preferences to accept, reject or withdraw those choices. The cart and checkout remain available after you decline."
      ]
    ]
  },
  "studio": {
    "title": [
      "Utiliser le Studio Arty",
      "Using Arty Studio"
    ],
    "sections": [
      [
        "Choisir et vérifier une création",
        "Choosing and checking a design",
        "Le Studio permet d’ajuster une création personnalisée avant de commander. Vérifiez le format, l’orientation, le cadrage, la quantité et les instructions. Les aperçus servent à contrôler vos choix.",
        "Studio lets you adjust a custom design before ordering. Check the size, orientation, crop, quantity and instructions. Use the preview to check your selections."
      ],
      [
        "Images et renseignements personnels",
        "Images and personal information",
        "Envoyez seulement les fichiers utiles à votre projet et assurez-vous d’avoir la permission d’utiliser les photos et œuvres fournies. Évitez les pièces d’identité et renseignements sensibles. Utilisez le formulaire de confidentialité si vous avez une question sur vos renseignements.",
        "Send only the files needed for the design and make sure you have permission to use supplied photos or artwork. Avoid identity documents and sensitive information. Use the privacy form if you have a question about your information."
      ],
      [
        "Obtenir de l’aide",
        "Getting help",
        "Si vous constatez une différence avec ce qui a été convenu, indiquez le format, la référence et le problème. Les garanties légales applicables demeurent en vigueur pour une création personnalisée.",
        "If you see a difference from what was agreed, provide the format, reference and problem. Applicable statutory warranties continue to apply to personalized goods."
      ]
    ]
  }
};

function publicGuide(key){
  if(!Object.hasOwn(guides,key))return null;
  const {title,sections}=guides[key];
  return {guide:true,updatedAt:'2026-12-05',locales:{
    fr:{title:title[0],sections:sections.map(([heading,,body])=>({heading,body}))},
    en:{title:title[1],sections:sections.map(([,heading,,body])=>({heading,body}))}
  }};
}

module.exports={publicGuide};

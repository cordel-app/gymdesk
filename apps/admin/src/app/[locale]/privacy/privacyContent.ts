// Public privacy policy, linked from the Google OAuth consent screen
// ("Cordel Fitness Pro"). Google refuses to publish an External OAuth app
// without a reachable privacy policy URL on an authorized domain, so this page
// must stay public (see isPublicRoute in src/middleware.ts).

export const PRIVACY_CONTACT_EMAIL = 'privacy@cordel.tech';
export const PRIVACY_LAST_UPDATED = '2026-12-19';

// The account-deletion section's anchor. Google Play's Data safety form points at
// `/{locale}/privacy#delete-account` as the app's account deletion URL (#1077), so
// the id must stay stable across locales and edits.
export const PRIVACY_DELETE_ACCOUNT_ID = 'delete-account';

export type PrivacySection = { id?: string; heading: string; paragraphs: string[] };
export type PrivacyContent = { title: string; lastUpdated: string; intro: string; sections: PrivacySection[] };

const en: PrivacyContent = {
  title: 'Privacy Policy',
  lastUpdated: 'Last updated',
  intro:
    'Cordel Fitness Pro is a gym management platform. This policy explains what personal data we process when gyms, their staff and their members use the platform, and why. It also covers the Cordel Fitness app for Android and iOS, which members use to reach their gym.',
  sections: [
    {
      heading: 'Who is responsible',
      paragraphs: [
        'Each gym using Cordel Fitness Pro is responsible for the data of its own members and staff. Cordel Fitness Pro processes that data on the gym\'s behalf to provide the service.',
        `For questions about this policy, contact ${PRIVACY_CONTACT_EMAIL}.`,
      ],
    },
    {
      heading: 'What data we process',
      paragraphs: [
        'Account data: name, email address and profile photo. When you sign in with Google we receive only your name, email address and profile photo; we do not access your Gmail, contacts, files or any other Google data. If you sign in with Apple we receive only your name and email address, which may be an address Apple creates to keep yours private.',
        'Gym data: memberships, bookings, attendance, training and nutrition plans, and payment records that the gym creates while using the platform.',
        'What members enter in the Cordel Fitness app: an optional phone number and profile photo, the bookings they make, the training they log (sets, weights and repetitions) and the readings of their personal goals, such as body weight, and the plans and products they buy.',
        'Payments: a card is entered on the payment provider\'s own page (MONEI) and goes straight to it; we never see or store the card number, only the result of the payment.',
        'On a phone, the app also registers a notification token so the gym\'s alerts can be delivered. The app does not access your location, contacts or advertising ID, and contains no advertising or analytics tools.',
      ],
    },
    {
      heading: 'Why we process it',
      paragraphs: [
        'To let you sign in, to provide the features the gym uses (memberships, bookings, billing, training), to send service emails such as booking or payment notifications, and to keep the platform secure.',
        'We do not sell personal data and do not use it for advertising.',
      ],
    },
    {
      heading: 'Service providers',
      paragraphs: [
        'We rely on providers that process data on our behalf: Clerk (authentication), Google (sign-in with Google), Apple (sign-in with Apple and delivery of notifications on iPhone), Oracle Cloud (database and server hosting), Cloudflare R2 (image storage), Resend (email delivery), Google Firebase Cloud Messaging (push notifications in the mobile app), Grafana Cloud (technical logs of the service, which may include IP addresses and internal identifiers) and MONEI (payments).',
      ],
    },
    {
      heading: 'Retention',
      paragraphs: [
        'We keep data while the gym uses the platform and as long as the law requires afterwards, for example for billing records. Deleted records are removed after the gym\'s recycle-bin period.',
      ],
    },
    {
      id: PRIVACY_DELETE_ACCOUNT_ID,
      heading: 'Delete your account',
      paragraphs: [
        'In the app, open Profile and choose Delete my account: your sign-in account is deleted at once and you are signed out.',
        `You can also delete your Cordel Fitness account and its personal data by emailing ${PRIVACY_CONTACT_EMAIL} from the address you sign in with, with the subject "Delete my account" and the name of your gym, or ask your gym to do it.`,
        'We delete the account and its personal data within 30 days. Records the law requires us to keep, such as invoices and payment records, are kept for the legal period and then deleted. Signing out of the app removes its notification token straight away.',
      ],
    },
    {
      heading: 'Your rights',
      paragraphs: [
        `You can ask to access, correct or delete your personal data, or object to its processing, by contacting your gym or ${PRIVACY_CONTACT_EMAIL}. You may also complain to your data protection authority (in Spain, the AEPD).`,
      ],
    },
  ],
};

const es: PrivacyContent = {
  title: 'Política de privacidad',
  lastUpdated: 'Última actualización',
  intro:
    'Cordel Fitness Pro es una plataforma de gestión de gimnasios. Esta política explica qué datos personales tratamos cuando los gimnasios, su personal y sus miembros usan la plataforma, y con qué fin. También cubre la app Cordel Fitness para Android e iOS, con la que los miembros acceden a su gimnasio.',
  sections: [
    {
      heading: 'Responsable',
      paragraphs: [
        'Cada gimnasio que usa Cordel Fitness Pro es responsable de los datos de sus miembros y de su personal. Cordel Fitness Pro trata esos datos por cuenta del gimnasio para prestar el servicio.',
        `Para cualquier consulta sobre esta política, escribe a ${PRIVACY_CONTACT_EMAIL}.`,
      ],
    },
    {
      heading: 'Qué datos tratamos',
      paragraphs: [
        'Datos de cuenta: nombre, correo electrónico y foto de perfil. Si inicias sesión con Google solo recibimos tu nombre, correo electrónico y foto de perfil; no accedemos a tu Gmail, contactos, archivos ni a ningún otro dato de Google. Si inicias sesión con Apple solo recibimos tu nombre y tu correo electrónico, que puede ser una dirección que Apple crea para mantener la tuya privada.',
        'Datos del gimnasio: altas, reservas, asistencia, planes de entrenamiento y nutrición, y registros de pago que el gimnasio crea al usar la plataforma.',
        'Lo que los miembros introducen en la app Cordel Fitness: un teléfono y una foto de perfil opcionales, las reservas que hacen, el entrenamiento que registran (series, pesos y repeticiones) y las mediciones de sus objetivos personales, como el peso corporal, y los planes y productos que compran.',
        'Pagos: la tarjeta se introduce en la página del propio proveedor de pagos (MONEI) y va directamente a él; nunca vemos ni guardamos el número de la tarjeta, solo el resultado del pago.',
        'En el móvil, la app también registra un identificador de notificaciones para poder entregar los avisos del gimnasio. La app no accede a tu ubicación, tus contactos ni tu identificador de publicidad, y no incluye herramientas de publicidad ni de analítica.',
      ],
    },
    {
      heading: 'Para qué los tratamos',
      paragraphs: [
        'Para que puedas iniciar sesión, ofrecer las funciones que usa el gimnasio (altas, reservas, cobros, entrenamiento), enviar correos del servicio como avisos de reservas o pagos, y mantener la plataforma segura.',
        'No vendemos datos personales ni los usamos con fines publicitarios.',
      ],
    },
    {
      heading: 'Proveedores',
      paragraphs: [
        'Nos apoyamos en proveedores que tratan datos por nuestra cuenta: Clerk (autenticación), Google (inicio de sesión con Google), Apple (inicio de sesión con Apple y entrega de notificaciones en iPhone), Oracle Cloud (alojamiento de la base de datos y de los servidores), Cloudflare R2 (almacenamiento de imágenes), Resend (envío de correos), Google Firebase Cloud Messaging (notificaciones de la app móvil), Grafana Cloud (registros técnicos del servicio, que pueden incluir direcciones IP e identificadores internos) y MONEI (cobros).',
      ],
    },
    {
      heading: 'Conservación',
      paragraphs: [
        'Conservamos los datos mientras el gimnasio usa la plataforma y, después, durante el tiempo que exija la ley, por ejemplo para los registros de facturación. Los registros eliminados se borran al terminar el periodo de la papelera del gimnasio.',
      ],
    },
    {
      id: PRIVACY_DELETE_ACCOUNT_ID,
      heading: 'Eliminar tu cuenta',
      paragraphs: [
        'En la app, abre Perfil y elige Eliminar mi cuenta: tu cuenta de acceso se elimina al momento y se cierra la sesión.',
        `También puedes eliminar tu cuenta de Cordel Fitness y sus datos personales escribiendo a ${PRIVACY_CONTACT_EMAIL} desde la dirección con la que inicias sesión, con el asunto "Eliminar mi cuenta" y el nombre de tu gimnasio, o pídeselo a tu gimnasio.`,
        'Eliminamos la cuenta y sus datos personales en un plazo de 30 días. Los registros que la ley nos obliga a conservar, como las facturas y los registros de pago, se guardan durante el plazo legal y después se eliminan. Al cerrar sesión en la app se elimina al momento su identificador de notificaciones.',
      ],
    },
    {
      heading: 'Tus derechos',
      paragraphs: [
        `Puedes pedir el acceso, la rectificación o la supresión de tus datos, u oponerte a su tratamiento, contactando con tu gimnasio o con ${PRIVACY_CONTACT_EMAIL}. También puedes reclamar ante la Agencia Española de Protección de Datos (AEPD).`,
      ],
    },
  ],
};

const ca: PrivacyContent = {
  title: 'Política de privadesa',
  lastUpdated: 'Darrera actualització',
  intro:
    'Cordel Fitness Pro és una plataforma de gestió de gimnasos. Aquesta política explica quines dades personals tractem quan els gimnasos, el seu personal i els seus membres fan servir la plataforma, i amb quina finalitat. També cobreix l\'app Cordel Fitness per a Android i iOS, amb la qual els membres accedeixen al seu gimnàs.',
  sections: [
    {
      heading: 'Responsable',
      paragraphs: [
        'Cada gimnàs que fa servir Cordel Fitness Pro és responsable de les dades dels seus membres i del seu personal. Cordel Fitness Pro tracta aquestes dades per compte del gimnàs per prestar el servei.',
        `Per a qualsevol consulta sobre aquesta política, escriu a ${PRIVACY_CONTACT_EMAIL}.`,
      ],
    },
    {
      heading: 'Quines dades tractem',
      paragraphs: [
        "Dades de compte: nom, correu electrònic i foto de perfil. Si inicies sessió amb Google només rebem el teu nom, correu electrònic i foto de perfil; no accedim al teu Gmail, contactes, fitxers ni a cap altra dada de Google. Si inicies sessió amb Apple només rebem el teu nom i el teu correu electrònic, que pot ser una adreça que Apple crea per mantenir la teva privada.",
        'Dades del gimnàs: altes, reserves, assistència, plans d\'entrenament i nutrició, i registres de pagament que el gimnàs crea en fer servir la plataforma.',
        "El que els membres introdueixen a l'app Cordel Fitness: un telèfon i una foto de perfil opcionals, les reserves que fan, l'entrenament que registren (sèries, pesos i repeticions) i les mesures dels seus objectius personals, com el pes corporal, i els plans i productes que compren.",
        "Pagaments: la targeta s'introdueix a la pàgina del mateix proveïdor de pagaments (MONEI) i va directament a ell; mai no veiem ni guardem el número de la targeta, només el resultat del pagament.",
        "Al mòbil, l'app també registra un identificador de notificacions per poder lliurar els avisos del gimnàs. L'app no accedeix a la teva ubicació, els teus contactes ni el teu identificador de publicitat, i no inclou eines de publicitat ni d'analítica.",
      ],
    },
    {
      heading: 'Per a què les tractem',
      paragraphs: [
        "Perquè puguis iniciar sessió, oferir les funcions que fa servir el gimnàs (altes, reserves, cobraments, entrenament), enviar correus del servei com avisos de reserves o pagaments, i mantenir la plataforma segura.",
        'No venem dades personals ni les fem servir amb finalitats publicitàries.',
      ],
    },
    {
      heading: 'Proveïdors',
      paragraphs: [
        "Ens recolzem en proveïdors que tracten dades per compte nostre: Clerk (autenticació), Google (inici de sessió amb Google), Apple (inici de sessió amb Apple i lliurament de notificacions a l'iPhone), Oracle Cloud (allotjament de la base de dades i dels servidors), Cloudflare R2 (emmagatzematge d'imatges), Resend (enviament de correus), Google Firebase Cloud Messaging (notificacions de l'app mòbil), Grafana Cloud (registres tècnics del servei, que poden incloure adreces IP i identificadors interns) i MONEI (cobraments).",
      ],
    },
    {
      heading: 'Conservació',
      paragraphs: [
        'Conservem les dades mentre el gimnàs fa servir la plataforma i, després, durant el temps que exigeixi la llei, per exemple per als registres de facturació. Els registres eliminats s\'esborren en acabar el període de la paperera del gimnàs.',
      ],
    },
    {
      id: PRIVACY_DELETE_ACCOUNT_ID,
      heading: 'Eliminar el teu compte',
      paragraphs: [
        "A l'app, obre Perfil i tria Eliminar el meu compte: el teu compte d'accés s'elimina al moment i es tanca la sessió.",
        `També pots eliminar el teu compte de Cordel Fitness i les seves dades personals escrivint a ${PRIVACY_CONTACT_EMAIL} des de l'adreça amb què inicies sessió, amb l'assumpte "Eliminar el meu compte" i el nom del teu gimnàs, o demana-ho al teu gimnàs.`,
        "Eliminem el compte i les seves dades personals en un termini de 30 dies. Els registres que la llei ens obliga a conservar, com les factures i els registres de pagament, es guarden durant el termini legal i després s'eliminen. En tancar la sessió a l'app se n'elimina al moment l'identificador de notificacions.",
      ],
    },
    {
      heading: 'Els teus drets',
      paragraphs: [
        `Pots demanar l'accés, la rectificació o la supressió de les teves dades, o oposar-te al seu tractament, contactant amb el teu gimnàs o amb ${PRIVACY_CONTACT_EMAIL}. També pots reclamar davant l'Agència Espanyola de Protecció de Dades (AEPD) o l'Autoritat Catalana de Protecció de Dades (APDCAT).`,
      ],
    },
  ],
};

const CONTENT: Record<string, PrivacyContent> = { en, es, ca };

export function privacyContentFor(locale: string): PrivacyContent {
  return CONTENT[locale] ?? en;
}

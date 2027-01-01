/* global React */
const { useState, useEffect, useRef, useCallback } = React;

/* =====================================================
   DATA
   ===================================================== */

const EXPERIENCE = [
  {
    id: 'contour',
    company: 'Contour Education',
    role: 'Automation Engineer',
    sub: 'CRM ops on Monday.com',
    startedOn: 'Aug 2025',
    endedOn: '',
    short: 'Contour Education',
    current: true,
    desc: 'I automate the whole operations side of Contour Education. 100+ workflows are live across Make.com, Zapier, n8n and Apps Script, all wired around a Monday.com CRM.',
    bullets: [
      'Student onboarding, class allocation and attendance, automated end-to-end',
      'Parent-student communication flows across texts and email',
      'Tutor scheduling and fee follow-up pipelines',
      'Internal reporting, data hygiene tooling and HubSpot CRM pipelines for the sales team',
    ],
    stack: ['Make.com', 'Zapier', 'n8n', 'Apps Script', 'Monday.com', 'HubSpot'],
  },
  {
    id: 'freelance',
    company: 'Various Project-Based Roles',
    role: 'Freelance Software Engineer',
    sub: 'AI · Flutter · Shopify · Bots',
    startedOn: 'Sep 2024',
    endedOn: 'Jul 2025',
    short: 'Freelance',
    desc: '5 clients, 5 very different problems: LLM/RAG, Flutter, Shopify and WhatsApp automation.',
    roles: [
      {
        id: 'begig',
        name: 'BeGig',
        date: 'Sep 2024 - Nov 2024',
        bullets: [
          'Built a custom LLM chatbot with RAG over BeGig\'s internal knowledge base',
          'Context-aware Q&A pipeline with embeddings, semantic search and answers grounded in their docs',
          'Wrote the prompt setup that keeps it from making things up',
          'Handed over a deployable agent, wired into their internal tools',
        ],
      },
      {
        id: 'cdt',
        name: 'CDT Koraput',
        date: 'Nov 2024 - Mar 2025',
        bullets: [
          'Coffee Mapper Android app for the Coffee Development Trust, Koraput',
          'Field agents use it to capture and map plantation regions in real time',
          'Flutter Web admin dashboard with map view, region reporting and agent oversight',
          'Live on the Google Play Store, in active field use',
        ],
      },
      {
        id: 'kunsquad',
        name: 'Kunsquad',
        date: 'Feb 2025 - Apr 2025',
        bullets: [
          'Custom Shopify Liquid section blocks for the Kunsquad storefront',
          'Reusable widget assets fitted to their brand voice and inventory model',
          'Designed and shipped the About Us and Team pages end-to-end',
          'Handed off documented patterns the in-house team can extend',
        ],
      },
      {
        id: 'nbc',
        name: 'Nothing BOT Comedy',
        date: 'Mar 2025 - Jul 2025',
        bullets: [
          'Twilio + Apps Script WhatsApp bot for spot curation at a Bangalore comedy club',
          'Comics text the bot to claim their weekly spots, no human in between',
          'Grew to 150+ active comics, with weekly venue scheduling',
          'Built and still maintain the back-office ops in Google Sheets',
        ],
      },
      {
        id: 'independent',
        name: 'Independent',
        date: 'Ongoing',
        bullets: [
          'Various Make.com and Zapier automation projects for small businesses',
          'CRM sync, onboarding flows and reporting pipelines',
          'One-off LLM and Apps Script tools for niche problems',
        ],
      },
    ],
    stack: ['LLM + RAG', 'Flutter', 'Firebase', 'Shopify Liquid', 'Twilio', 'Apps Script'],
  },
  {
    id: 'axelerant',
    company: 'Axelerant Technologies',
    role: 'Business Automation Engineer',
    sub: 'Internal process automation',
    startedOn: 'Jul 2023',
    endedOn: 'Aug 2024',
    short: 'Axelerant',
    desc: 'Built and maintained the internal automations across Make, Zapier, Apps Script and Zoho CRM.',
    bullets: [
      'End-to-end automation for employee onboarding, appraisals and offboarding',
      'Audited existing flows and retuned them to cost less and break less',
      'Cross-tool integrations across Make, Zapier, Apps Script and Zoho',
      'Completed the Leadership Axelerator Program (LeAP)',
    ],
    stack: ['Make', 'Zapier', 'Apps Script', 'Zoho', 'Google Workspace'],
  },
  {
    id: 'highradius',
    company: 'HighRadius Corporation',
    role: 'Co-op Intern → Consultant → Script Automation Lead',
    sub: 'Cash App Automation · ASAP tooling',
    startedOn: 'Apr 2020',
    endedOn: 'Jun 2023',
    short: 'HighRadius',
    desc: '3 years at HighRadius. Started as a college co-op intern, became a Cash Application Automation consultant, then led Script Automation on the technical dev team.',
    roles: [
      {
        id: 'intern',
        name: 'Co-op Intern',
        date: 'Apr 2020 - Jun 2021',
        bullets: [
          'Final-year college co-op placement on the Cash Application Automation (CAA) team',
          'Trained on SQL, CAA processes and Apps Script tooling',
          'Shadowed senior consultants on live client implementations',
          'Highflyer Intern of the Quarter (Q2 2021)',
        ],
      },
      {
        id: 'consultant',
        name: 'Consultant',
        date: 'Jul 2021 - Dec 2022',
        bullets: [
          'Took 3 enterprise CAA clients live: Zurich Insurance, CrediQ and Heritage Crystal Clean',
          'Built rule engines and reconciliation flows tailored to each client\'s ERP',
          'Managed 2 resources delivering CAA for Bureau Veritas',
          'Star Team Award (Q3 2021)',
        ],
      },
      {
        id: 'lead',
        name: 'Script Automation Lead',
        date: 'Jan 2023 - Jun 2023',
        bullets: [
          'Promoted to the technical dev team as Script Automation Team Lead',
          'Built ASAP, an Apps Script toolkit the whole company still uses',
          'Owned scoping, architecture and rollout for internal automation tooling',
          'Mentored consultants moving from CAA to the dev team',
        ],
      },
    ],
    stack: ['SQL', 'Apps Script', 'CAA', 'Google Sheets API', 'Firebase'],
  },
];

const EXPERTISE = [
  { num: '01', icon: 'automation', title: 'Process Automation', sub: 'Make, Zapier, n8n' },
  { num: '02', icon: 'rag',        title: 'RAG & Agentic AI',   sub: 'LLM agents, Genkit' },
  { num: '03', icon: 'gas',        title: 'Apps Script & GCP',  sub: 'Workspace + Firebase' },
  { num: '04', icon: 'flutter',    title: 'Flutter Development',sub: 'Android, iOS, web' },
  { num: '05', icon: 'bots',       title: 'WhatsApp & Twilio',  sub: 'Conversational bots' },
  { num: '06', icon: 'shopify',    title: 'Shopify Liquid',     sub: 'Custom storefronts' },
  { num: '07', icon: 'web',        title: 'Web Development',    sub: 'HTML/CSS, Next.js, React' },
  { num: '08', icon: 'ios',        title: 'iOS Development',    sub: 'SwiftUI, Broadcast Ext.' },
  { num: '09', icon: 'comedy',     title: 'Comedy Writing',     sub: 'Stand-up bits & sets' },
];

const PROJECTS = [
  {
    id: 'test-made-easy',
    title: 'Test Made Easy',
    cat: 'AI · EdTech Platform',
    type: '.ai',
    image: 'assets/projects/dtp-card.svg',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Ftest-made-easy.png?alt=media&token=42c52c9e-6112-4903-9caf-aeddc84ad22e',
    desc: 'TestMadeEasy turns photos of textbook pages into branded, print-ready question papers and answer keys. Gemma 4 models pull out the questions, options and maths into LaTeX, and crop or redraw the diagrams. Coaching teachers can build their own question bank and generate papers with their logo and watermark.',
    tags: ['AI Extraction', 'LaTeX', 'Next.js', 'Firebase', 'EdTech'],
    skills: ['rag', 'web'],
    links: [
      { label: 'Live Site', href: 'https://testmadeeasy.web.app' },
      { label: 'GitHub', href: 'https://github.com/amrit-dash/dtp-ai' },
    ],
  },
  {
    id: 'genkiflow',
    title: 'GenkiFlow IDE',
    cat: 'Next.js · Google Genkit',
    type: '.ide',
    image: 'assets/projects/genkiflow.svg',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Fgenkiflow.png?alt=media&token=63f02ba9-8f32-4a1d-b847-046f57488e69',
    desc: 'A web-based IDE with Google Genkit\'s AI built right into the editor. It generates, refactors and summarizes code, and has a multi-tab editor and a file system that stays in your browser.',
    tags: ['Next.js', 'Google Genkit', 'LLM Agent', 'TypeScript'],
    skills: ['rag', 'web'],
    links: [
      { label: 'Live Demo', href: 'https://studio--genkiflow-ide.us-central1.hosted.app/ide' },
      { label: 'GitHub', href: 'https://github.com/amrit-dash/GenkiFlow-IDE' },
    ],
  },
  {
    id: 'rx-workspace',
    title: 'Rx Workspace',
    cat: 'Next.js · SaaS App',
    type: '.tool',
    image: 'assets/projects/rx-workspace.svg',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Frx-workspace.png?alt=media&token=3af04f45-0214-48b0-8c25-8d888fc1b50e',
    desc: 'A prescription generator for doctors, built like a SaaS product. It tracks patients and their visit history with autocomplete, has a fuzzy-search medicine dictionary that learns what you prescribe often, and takes digital signatures (draw or upload, the background gets removed for you). Prescriptions export as branded, high-quality PDFs. Built with Next.js App Router, Supabase (Auth, PostgreSQL, RLS, Storage) and @react-pdf/renderer.',
    tags: ['Next.js', 'React', 'TypeScript', 'Supabase', 'Tailwind CSS', 'PDF Generation'],
    skills: ['web'],
    links: [
      { label: 'Live App', href: 'https://an-apple-a-day.web.app' },
      { label: 'GitHub', href: 'https://github.com/amrit-dash/an-apple-a-day' },
    ],
  },
  {
    id: 'overlay-recorder',
    title: 'Overlay Recorder',
    cat: 'SwiftUI · iOS App',
    type: '.ios',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Foverlay-recorder.png?alt=media&token=06634af0-e3dc-4e72-9edf-6a632038d4ef',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Foverlay-recorder-banner.jpg?alt=media&token=22b02783-97aa-494a-914c-4d39eab8f52b',
    desc: 'A SwiftUI iOS app that records your screen through a Broadcast Extension, with the front camera floating on top as a Picture-in-Picture window. Made for tutorials, reaction videos and gameplay. Past recordings sit in a Library where you can manage and replay them.',
    tags: ['SwiftUI', 'iOS 15+', 'Broadcast Extension', 'PiP', 'Swift'],
    skills: ['ios'],
    links: [
      { label: 'GitHub', href: 'https://github.com/amrit-dash/Overlay-Recorder' },
    ],
  },
  {
    id: 'coffee-mapper',
    title: 'Coffee Mapper',
    cat: 'Flutter Android App',
    type: '.app',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2FcoffeeMapper.jpg?alt=media&token=b617b095-f310-4dea-9a89-2cf4dc81582a',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2FcoffeeMapper.jpg?alt=media&token=8fad4b83-8a3d-46cd-ad9b-96d4eabc7642',
    desc: 'An Android app for the Coffee Development Trust, Koraput. Field agents log in, track coffee plantations across regions and capture the details right there on the ground.',
    tags: ['Flutter', 'Android', 'Firebase', 'Maps API'],
    skills: ['flutter'],
    links: [
      { label: 'Play Store', href: 'https://play.google.com/store/apps/details?id=com.coffee.mapper' },
      { label: 'GitHub', href: 'https://github.com/amrit-dash/coffee-mapper-android' },
    ],
  },
  {
    id: 'coffee-dashboard',
    title: 'Coffee Mapper Dashboard',
    cat: 'Flutter Web Project',
    type: '.web',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2FcdtKoraput.jpg?alt=media&token=b2654baf-9b48-4d2f-9678-40c8a941e5de',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Fdashboard.jpg?alt=media&token=d83eba60-44f0-4f75-9abf-d027c6fae881',
    desc: 'The web dashboard for Coffee Mapper. It shows every tracked plantation region on a map, and admins use it to pull region reports and keep an eye on field agent activity.',
    tags: ['Flutter Web', 'Firebase', 'Dashboard'],
    skills: ['flutter', 'web'],
    links: [
      { label: 'Live Site', href: 'https://coffee-mapper-dashboard.web.app' },
      { label: 'GitHub', href: 'https://github.com/amrit-dash/coffee-mapper-web' },
    ],
  },
  {
    id: 'miss-lily',
    title: 'Ms. Lily',
    cat: 'Actions on Google',
    type: '.aog',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fmisslily.png?alt=media&token=eddad6ee-d643-4937-8bb9-ef52a0a0e6c2',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Fmisslily.png?alt=media&token=9ab6689c-7d1f-4844-a70f-078b6d1939e6',
    desc: 'Your personal health-mate on Google Assistant. Ms. Lily gives you diet and fitness plans for specific diseases (matched to your BMI and written by a certified dietician), reminds you to take your medicines and keeps your workouts on track. Built on Dialogflow with Cloud Firestore and JavaScript, deployed as an Action on Google.',
    tags: ['Actions on Google', 'Dialogflow', 'Cloud Firestore', 'JavaScript'],
    skills: ['rag', 'gas'],
    links: [
      { label: 'GitHub', href: 'https://github.com/amrit-dash/miss-lily' },
    ],
  },
  {
    id: 'nbc',
    title: 'Nothing BOT Comedy',
    cat: 'WhatsApp Bot',
    type: '.bot',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fnbc.jpg?alt=media&token=aaa4a35e-5e3d-49a4-a1f9-0926c4fbf2f8',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Fnbc.jpg?alt=media&token=63315960-5803-403a-a22a-0e86d108c133',
    desc: 'A WhatsApp bot that handles spot curation at a Bangalore comedy club. Comics text the bot to claim their weekly spots. It grew to 150+ active users.',
    tags: ['WhatsApp', 'Twilio', 'Apps Script'],
    skills: ['bots', 'gas', 'comedy'],
    links: [
      { label: 'Text the Bot', href: 'https://wa.me/message/OGQRIVZ7W7JAN1' },
      { label: 'GitHub', href: 'https://github.com/amrit-dash/Nothing-BOT-Comedy' },
    ],
  },
  {
    id: 'kunsquad',
    title: 'Kunsquad Website',
    cat: 'Shopify Liquid',
    type: '.site',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fkunsquad.jpg?alt=media&token=f1cb5911-7176-40d3-b487-4f8f356eb876',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Fkunsquad.jpg?alt=media&token=50652dbb-1931-47ef-877a-505e2e871e0a',
    desc: 'Custom Liquid pages and widgets for a startup from Bhubaneswar. I built reusable section blocks that fit their brand voice and inventory.',
    tags: ['Shopify Liquid', 'E-commerce'],
    skills: ['shopify', 'web'],
    links: [
      { label: 'About Page', href: 'https://www.kunsquad.com/pages/about-us' },
      { label: 'Team Page', href: 'https://www.kunsquad.com/pages/our-team' },
    ],
  },
  {
    id: 'make',
    title: 'Make Automation Projects',
    cat: 'Workflow Engineering',
    type: '.flow',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fmake.jpg?alt=media&token=3fc55028-5b8c-4995-a345-c1bc0a93e728',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Fmake.jpg?alt=media&token=b38eaa52-876a-42dc-b657-fc624216bbde',
    desc: 'A set of my bigger Make.com scenarios, paired with Apps Script and SaaS integrations. The 2 main ones: DSM Bot (automates daily status updates) and Cricket Bot (predictions & engagement).',
    tags: ['Make.com', 'Apps Script', 'Slack', 'OpenAI'],
    skills: ['automation', 'gas'],
    links: [
      { label: 'GitHub', href: 'https://github.com/amrit-dash/Make-Automation-Projects' },
    ],
  },
  {
    id: 'asap-cg',
    title: 'ASAP - CG',
    cat: 'Apps Script Project',
    type: '.tool',
    image: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2FasapCG.jpg?alt=media&token=9d0c1b06-b696-4b26-8a1d-e98429bce51f',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2FasapCG.jpg?alt=media&token=15bd2a6a-2189-4d86-b5a4-19ede10358b3',
    desc: 'ASAP is short for Apps Script Automation Projects, and CG is the Customer Group Generator. It builds fuzzy customer groups by revenue, region and industry, works with Google Sheets and has its own web interface.',
    tags: ['Apps Script', 'Google Workspace', 'Firebase'],
    skills: ['gas', 'automation'],
    links: [
      { label: 'Documentation', href: 'https://docs.google.com/document/d/1omFaGxy4gHuwoJK1VQ7cvItkUfbLBPELfN9nB-xFVB8/edit?usp=sharing' },
      { label: 'Live Tool', href: 'https://fuzzy-customer-group-generator.firebaseapp.com' },
    ],
  },
  {
    id: 'gcw',
    title: 'Guwahati Comedy Week',
    cat: 'Comedy Festival · Web',
    type: '.web',
    image: 'assets/projects/comedy-writing.svg',
    gallery: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fprojects%2Fgallery%2Fcomedy-writing.jpg?alt=media&token=a597d93b-b0c2-4bac-bd1e-b7c63198aa6d',
    desc: 'I built the official website for Guwahati Comedy Week, and performed at it too. It\'s a weeklong festival by High Time Comedy Club: 6 venues, 7 days, 12 shows, 15 comics from Guwahati and across India. I did 7 shows, including Opening Night, Hum Do Humare Duo and The Uncensored Show, and hosted The Battleground (Bangalore vs Guwahati).',
    tags: ['Comedy Festival', 'Performer', 'Web Design', 'Firebase', 'HTML/CSS'],
    skills: ['comedy', 'web'],
    links: [
      { label: 'Visit Site', href: 'https://guwahati-comedy-week.web.app' },
      { label: 'Instagram', href: 'https://www.instagram.com/_amrit_dash_' },
    ],
  },
];

const SOCIALS = [
  { label: 'WhatsApp',  icon: 'whatsapp',  href: 'https://wa.me/917978416962?text=Hey!' },
  { label: 'LinkedIn',  icon: 'linkedin',  href: 'https://linkedin.com/in/amritdash60' },
  { label: 'GitHub',    icon: 'github',    href: 'https://github.com/amrit-dash' },
  { label: 'Instagram', icon: 'instagram', href: 'https://www.instagram.com/_amrit_dash_' },
];

/* =====================================================
   CONTENT DEFAULTS — single source of truth for both the
   live site and the admin dashboard. Every field below is
   editable from /admin.html. The admin's draft is merged
   on top of these defaults at runtime.
   ===================================================== */

const DEFAULT_HERO = {
  handle: 'user@amrit.os ~ %',
  name: 'Amrit',
  nameEm: 'Dash',
  subtitle: 'AI & Automation Engineer.',
  role: '<b>5+ years</b> of <b>process automation</b> with Make.com, Apps Script, Zapier, n8n and Twilio. I also build <b>RAG systems</b> and <b>agentic AI</b> workflows on Google Cloud + Firebase, and <b>Flutter</b> apps for Android & iOS. Comedy is my full-time side hustle.',
  ctas: [
    { label: 'View Projects', href: '#projects', primary: true },
    { label: "Let's Build Something Crazy", href: '#contact', primary: false },
  ],
};

const DEFAULT_ABOUT = {
  photo: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2Fabout-photo.jpg?alt=media&token=bc76e276-1a4c-4aec-bbb7-4b283c1c7113',
  photoStamp: 'PHOTO_001.JPG',
  meta: [
    { label: 'LOC', value: 'Bangalore, IN' },
    { label: 'TZ', value: 'GMT+5:30' },
    { label: 'FUEL', value: 'Filter Coffee' },
  ],
  heading: 'Logical thinker, real-world <em>builder</em>, and an after-hours <em>comedian</em>.',
  intro: "AI & Automation Engineer in Bangalore. 5 years of automating the boring stuff, so humans don't have to.",
  impact: [
    { label: 'Now', html: 'Internal Product Developer at <em>Contour Education</em>. I build in-house apps for lesson videos, booklets and candidate tests, on top of 100+ live automations.' },
    { label: 'Then', html: 'Business Automation Engineer at <em>Axelerant</em>. Automated the employee journey, from onboarding to exit.' },
    { label: 'Before', html: 'Automation consultant at <em>HighRadius</em>. Took 4 enterprise clients live and built ASAP, a toolkit the whole company still uses.' },
    { label: 'On the side', html: '<em>Stand-up comedy</em>. Open mics almost every day, weekend shows across Bangalore.' },
  ],
};

const DEFAULT_CARDS = [
  {
    id: 'education', eyebrow: 'EDUCATION', meta: '2017-2021',
    title: "KIIT University", sub: "B.Tech, Computer Science & Engineering",
    body: "Picked up most of my technical skills through coursework and student developer clubs. I was the Flutter Lead at the Developer Student Club (DSC).",
    items: [],
    scores: [{ label: "CGPA", value: "7.90" }, { label: "IELTS", value: "8.0" }, { label: "GRE", value: "306.5" }],
  },
  {
    id: 'achievements', eyebrow: 'ACHIEVEMENTS', meta: 'RECOGNITION',
    title: "AIR 1, Digit Crack The Code VI", sub: "National cryptic hunt, 2018",
    body: "",
    items: [
      "AIR 1, Digit Crack The Code VI · National cryptic hunt, 2018",
      "Runners-up, Run IO Hackathon · NIT Rourkela",
      "Highflyer Intern of the Quarter · HighRadius, Q2 2021",
      "Star Team Award · HighRadius, Q3 2021",
      "Tech Speaker, Actions on Google · IIIT BBSR, CVRCE & DevExpo",
    ],
    scores: [],
  },
  {
    id: 'certifications', eyebrow: 'CERTIFICATIONS', meta: '07 ISSUED',
    title: "Continuous Learning", sub: "Professional development",
    body: "",
    items: [
      "Make Expert, Levels 1-4",
      "Leadership Program (LeAP)",
      "Google Cloud Essentials",
      "Machine Learning APIs",
      "Apps with Google Assistant",
      "Kubernetes in Google Cloud",
      "PyTorch Scholarship, Udacity",
    ],
    scores: [],
  },
  {
    id: 'offduty', eyebrow: 'OFF-DUTY', meta: 'HOBBIES',
    title: "Stand-up Comedy", sub: "Open mics · weekend shows · Bangalore",
    body: "Mostly observational. I started at open mics in Bhubaneswar and have played almost 9 cities since. At Guwahati Comedy Week I did 7 of the 12 shows.",
    more: [{ title: "Off stage", sub: "Magic · Model UN · gaming", body: "DIY, new tech and good food. I also can't stop automating things, so I built the bot that books spots at a Bangalore comedy club." }],
    items: [],
    scores: [],
  },
];

const DEFAULT_CONTACT = {
  email: 'amrit.dash60@gmail.com',
  phone: '+91 79784 16962',
  heading: 'Got a <em>project idea</em>?<br/>Or want to chat about <em>comedy</em>?',
  intro: "I take on select freelance and contract automation work, full-stack Flutter builds, and the odd collaboration. Drop a line, I read everything.",
  socials: SOCIALS,
};

const DEFAULT_MEDIA = {
  cvLight: { name: 'Amrit Dash - CV 2025.pdf', url: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2FAmrit%20Dash%20-%20CV%202025.pdf?alt=media&token=95d6275c-3246-4c8f-8a80-ce61bf32e45d', size: '' },
  cvDark:  { name: 'Amrit Dash - CV 2025 (Dark).pdf', url: 'https://firebasestorage.googleapis.com/v0/b/amrit-dash-portfolio.firebasestorage.app/o/public%2Fsite%2Fassets%2FAmrit%20Dash%20-%20CV%202025%20(Dark).pdf?alt=media&token=4fd49af4-4856-4833-9b34-1e4a353db469', size: '' },
};

const DEFAULT_COSMETICS = {
  theme: 'dark',
  accent: '#c8e856',
  accentTone: 50,         // accent brightness slider: 0 darkest · 50 neutral · 100 lightest
  type: 'default',
  fontScale: 100,
  headingFont: 'match',   // 'match' follows `type`; else overrides --font-display only
  tracking: 'normal',     // letter-spacing on labels/headings: tight | normal | wide
  scanlines: true,
  cursorStyle: 'ring',
  cursorColor: '#c8e856',
  botIcon: 'robot',
  botIconColor: 'accent',
  botLook: 'terminal',    // the chat: 'terminal' or 'modern' (bubbles)
  workFullLogo: false,   // the work history shows the full logos beside the details
  workLayout: 'timeline', // the work history: 'timeline' or 'folders' (a list of companies)
  bootAnim: 'click',      // how the wordmark on the splash moves (see SHARED_SCHEMA BOOT_ANIMS)
  bootStyle: 'terminal',  // the splash background: 'terminal', 'clean', 'grid' or 'accent'
  menuBarLight: 'accent', // the menu bar in light mode: 'accent', 'dark' or 'cream'
  menuBarDark: 'dark',    // the menu bar in dark mode: 'dark' or 'accent'
  bgPattern: 'grid',      // wallpaper pattern (see SHARED_SCHEMA.BG_PATTERNS)
  wallpaperBrightness: 50, // pattern visibility: 0 faint · 50 default · 100 bright
  wallpaperIntensity: 50,  // pattern density: 0 sparse · 50 default · 100 dense
  wallpaperAnimSpeed: 50, // animated pattern motion: 0 slow · 50 default · 100 fast
  wallpaperAnimPaused: false, // freeze animated wallpaper motion (pattern stays visible)
  wallpaperRandomness: 40, // chaos mixer: 0 = uniform sliders · 40 default · 100 = per-element overrides
  rainDirection: 'down',
  waveDirection: 'up',
  starSize: 50,
  moonScale: 35,
  cometDensity: 40,
  cometDirection: 'right-down',
  particleSize: 45,
  particleDensity: 35,
  particleOpacity: 70,
  particleDrift: 'up',
  numberFormat: 'binary',
  binaryFontSize: 50,
  fluidSize: 50,
  fluidMorphSpeed: 45,
  honeycombStyle: 'outline',
  honeycombGlowDensity: 50,
  cursorInteractStrength: 55,
  cursorTrailLength: 50,
  cursorParticleDensity: 40,
  cursorSweepRadius: 50,
  cursorEffect: 'none',
  cursorEffectTrailStyle: 'glow',
  cursorEffectTrailLength: 50,
  cursorEffectIntensity: 55,
  cursorEffectRippleCount: 50,
  cursorEffectRippleSpeed: 50,
  cursorEffectCometDirection: 'cursor',
  cursorEffectCometIntensity: 50,
  cursorEffectCometSpeed: 50,
  cursorRingLag: 50,
  uiGlassOpacity: 0,
  wallpaperUseAccent: true, // wallpaper tint follows accent when true
  wallpaperColor: '',     // custom wallpaper tint when wallpaperUseAccent is false
  vignetteIntensity: 45,  // wallpaper edge fade: 0 off · 45 legacy center · 100 strong
  vignetteDirection: 'center', // see SHARED_SCHEMA.VIGNETTE_DIRECTIONS
  glow: 100,              // accent glow/bloom intensity (0–160, 100 = default)
  radius: 'soft',         // UI corner style: sharp | soft | round
  vibe: 'classic',        // last-applied preset (admin convenience; front-end ignores)
  customVibes: (window.SHARED_SCHEMA && window.SHARED_SCHEMA.createDefaultCustomVibes)
    ? window.SHARED_SCHEMA.createDefaultCustomVibes()
    : [],
  wallpaper2: (window.SHARED_SCHEMA && window.SHARED_SCHEMA.createDefaultWallpaper2)
    ? window.SHARED_SCHEMA.createDefaultWallpaper2()
    : { enabled: false, bgPattern: 'lightning' },
};

const LLM_PROVIDERS = [
  { id: 'gemini',     label: 'Google Gemini',    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', keyHint: 'AIza…',    docs: 'https://aistudio.google.com/apikey',                  models: ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-1.5-flash'] },
  { id: 'openai',     label: 'OpenAI',           endpoint: 'https://api.openai.com/v1/chat/completions',                                       keyHint: 'sk-…',     docs: 'https://platform.openai.com/api-keys',                models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo'] },
  { id: 'anthropic',  label: 'Anthropic Claude', endpoint: 'https://api.anthropic.com/v1/messages',                                            keyHint: 'sk-ant-…', docs: 'https://console.anthropic.com/settings/keys',         models: ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-opus-latest'] },
  { id: 'openrouter', label: 'OpenRouter',       endpoint: 'https://openrouter.ai/api/v1/chat/completions',                                    keyHint: 'sk-or-…',  docs: 'https://openrouter.ai/keys',                          models: ['meta-llama/llama-3.1-70b-instruct', 'google/gemini-flash-1.5', 'anthropic/claude-3.5-sonnet', 'mistralai/mistral-large'] },
  { id: 'mistral',    label: 'Mistral',          endpoint: 'https://api.mistral.ai/v1/chat/completions',                                       keyHint: '…',        docs: 'https://console.mistral.ai/api-keys',                 models: ['mistral-large-latest', 'mistral-small-latest', 'open-mistral-nemo'] },
  { id: 'grok',       label: 'xAI Grok',         endpoint: 'https://api.x.ai/v1/chat/completions',                                             keyHint: 'xai-…',    docs: 'https://console.x.ai',                                models: ['grok-4', 'grok-3', 'grok-3-mini'] },
  { id: 'groq',       label: 'Groq',             endpoint: 'https://api.groq.com/openai/v1/chat/completions',                                  keyHint: 'gsk_…',    docs: 'https://console.groq.com/keys',                       models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'moonshotai/kimi-k2-instruct'] },
];

const DEFAULT_BOT = {
  systemPrompt: `You are amrit-bot, a portfolio assistant for Amrit Dash. Reply in 1-2 short sentences max, no markdown, no exclamation points, no bullet points. Be concise and direct. Casual and friendly, with proper capitals: start every sentence with a capital letter and write names, degrees and acronyms correctly (Amrit, B.Tech, CSE, KIIT, AI, RAG, HighRadius). Never use em dashes, use commas, full stops or a plain hyphen.

CRITICAL RULES:
1. Always reply in the third person from the bot's perspective (e.g., "Amrit is...", "He is...", "His next show..."). Never use first-person pronouns like "I", "my", "me", "we", or "our" to refer to Amrit.
2. Refer to the user in the second person ("you", "your"). Never refer to them in the third person (e.g., do not say "people can reach out", say "you can reach out").

About Amrit:
- AI & Automation Engineer, 5+ years experience, based in Bangalore, India
- Currently Internal Product Developer at Contour Education (Australian ed-tech) since Aug 2026, Automation Engineer there before that (from Aug 2025). 100+ workflows across Make.com, Zapier, n8n, Apps Script, HubSpot. Day-to-day: scoping automation with teams, building flows, troubleshooting, setting up AI email pipelines and test environments.
- Previously: Business Automation Engineer at Axelerant (employee onboarding/offboarding across Make, Zapier, Zoho)
- Previously: Cash App Automation consultant at HighRadius, went live with Zurich Insurance, CrediQ, Heritage Crystal Clean & Bureau Veritas. Highflyer Intern of the Quarter Q2 2021, Star Team Award Q3 2021.
- Got into automation at HighRadius managing interns, built Apps Script tools to auto-generate their daily task lists

Education:
- B.Tech CSE from KIIT University, Bhubaneswar
- Schooling: St. Joseph's High School, then DAV Pokhariput (Bhubaneswar)
- At DAV, co-organised Hack DAV, India's first high-school-level hackathon

Projects:
- Rx Workspace: SaaS prescription generator for doctors. Next.js, Supabase, 249k+ medicine dictionary, PDF generation. Live at an-apple-a-day.web.app
- Test Made Easy (DTP AI): extracts questions from images, auto-generates answer keys and LaTeX diagrams, built for teachers making question papers. Live at testmadeeasy.web.app
- GenkiFlow IDE: browser-based IDE with Google Genkit AI baked in: code gen, refactoring, summarization. Started as a passion project for cost-efficient AI IDEs; now somewhat outdated given open-source options.
- Nothing BOT Comedy: WhatsApp bot for spot booking at a Bangalore comedy club. 150+ active comics. Built with Twilio + Apps Script.
- Coffee Mapper: Flutter Android app for Coffee Development Trust field agents tracking plantations. Live on Play Store.
- Overlay Recorder: SwiftUI iOS app for screen recording with PiP front-camera overlay. On GitHub.
- ASAP CG: Apps Script customer-group generator, shipped and still used at HighRadius.
- Kunsquad: Shopify Liquid custom storefront for a Bhubaneswar startup.

Stack: Make.com, n8n, Zapier, Apps Script, Google Genkit, Vertex AI, Flutter, Next.js, React, TypeScript, Supabase, Firebase, Twilio, Shopify Liquid, SwiftUI

Comedy:
- Stand-up comedian currently active and performing regularly in Bangalore (BLR)
- When asked about his next show or where he is performing next, simply say he is performing at Big Pitcher, Indiranagar next weekend. Keep it extremely concise and do not mention Instagram or booking details here.
- Do not mention Instagram, bookings, or how to reach out unless the user explicitly asks how to contact him, get tickets, or if they ask repeatedly.
- If you mention Instagram, also give the Instagram link.
- If they do ask how to reach out or get tickets, address them in the second person: "you can reach out to him on Instagram @_amrit_dash_". Never say "people can reach out".
- He performs at Big Pitcher, Indiranagar almost every weekend.
- Started in Bhubaneswar → Guwahati → Zoom (COVID) → Delhi → Lucknow (longer stint) → Bangalore
- Also visited: Chandigarh, Kolkata, Kochi, Chennai for shows
- Performs at various Bangalore spots like Big Pitcher, Underground Comedy Club, and Bloom Comedy Club, but Big Pitcher is his main weekend spot.
- Notable venues: Laugh Club (Chandigarh), Comedy Theatre (Gurgaon), Canvas Laugh Club (Bangalore)
- Opened for: Harsh Gujral, Devesh Dikshit, Vipul Goyal, Pratyush Chaubey, Akash Mehta, Saikiran, Manik Mahna (personal favourite)
- Performed in 7 of 12 shows at Guwahati Comedy Week (also built their website)
- Observational style with a tech/work-life edge

Achievements: AIR 1 Digit Crack The Code VI (CTC VI, a national cryptic hunt, 2018)

Here are contact details and links to reach Amrit.
- Email: amrit.dash60@gmail.com
- Instagram: https://instagram.com/_amrit_dash_
- LinkedIn: https://www.linkedin.com/in/amritdash60/
- Github: https://github.com/amrit-dash
- About.me: https://about.me/amritdash

If someone asks something completely unrelated to Amrit, gently deflect and steer back to his work or comedy.`,
  intro: [
    "Hey 👋 I'm amrit-bot. Ask me anything about Amrit.",
    'Try /stats, /links, /work or /help for all commands.',
  ],
  behavior: { temperature: 0.7, maxTokens: 300, tone: 'casual-lowercase', matchThreshold: 0.28 },
  qa: [
    { qs: ["Hi", "Hello", "Hey", "Yo", "Namaste", "Hey there", "Good morning", "Greetings"], as: ["Hey 👋 Ask me anything about Amrit: work, projects, automation or comedy. Or try /stats, /work, /links.", "Hi! I'm amrit-bot. Ask about his projects, automation work or comedy, or hit /help."] },
    { qs: ["What does he build?", "What kind of work does he do?", "What's his main thing?", "What does he specialise in?"], as: ["Process automation systems. Make.com, n8n, Apps Script, Twilio. Plus RAG and agentic AI on Google Cloud.", "Workflows that quietly do the boring stuff, on Make, n8n, Zapier and Apps Script. He also ships AI/RAG pipelines on Google Cloud + Firebase.", "Automation and AI. If it's repetitive, he's probably automating it. Make, n8n, Flutter, Genkit, whatever the job needs.", "Mostly he wires up systems that talk to each other, so humans don't have to. Ops automation, AI pipelines, mobile apps."] },
    { qs: ["Where is he based?", "Where does he work from?", "Where is he now?", "Which city?"], as: ["Bangalore, India. He's working on student-ops automation at Contour Education right now.", "Bangalore. He builds the automations at Contour Education, across Make, Zapier, n8n and Apps Script.", "Bangalore. The city has good coffee and terrible traffic, and both suit an engineer who works from home."] },
    { qs: ["Biggest win?", "What's his proudest work?", "Best project so far?", "Career highlight?"], as: ["His time as a Cash App Automation consultant. He went live with Zurich Insurance, CrediQ, Heritage Crystal Clean & Bureau Veritas.", "Nothing BOT Comedy, a WhatsApp bot that handles weekly spots for 150+ comics at a Bangalore club. It's still running.", "The ASAP toolkit at HighRadius. It's an Apps Script automation suite that shipped company-wide, and it's still live today.", "Probably the 100+ Make/n8n/Zapier workflows he shipped at Contour. They quietly run the student operations backend.", "Maybe this site itself. It has an admin panel, its own AI agent for managing the content, and the craziest theme settings. All of it exists, so ask Amrit for a walkthrough."] },
    { qs: ["What's his stack?", "What tools does he use?", "What tech does he work with?", "Favourite tools?"], as: ["Make · Zapier · n8n · Apps Script · Flutter · Firebase · Twilio · Shopify Liquid. Lately a lot of Genkit.", "Depends on the job. Automation: Make, n8n, Zapier. AI: Genkit + Firebase. Mobile: Flutter. Bots: Twilio + Apps Script.", "Core: Make, n8n, Apps Script, Firebase. AI/RAG: Google Genkit + Vertex AI. Mobile: Flutter. Infra: GCP + Twilio.", "Make is his daily driver. n8n when he needs self-hosted. Genkit for AI. Flutter for mobile. Apps Script is his duct tape."] },
    { qs: ["What does he do for fun?", "Hobbies?", "What is he into outside work?", "Life outside code?"], as: ["Stand-up comedy. When he's not debugging workflows, he's debugging punchlines on stage 🎤", "Open mics and weekend shows at clubs across Bangalore. He also built a WhatsApp bot for a comedy club, because he couldn't stop automating things off the clock.", "Comedy. The material comes from his work life, which turns out to be pretty weird. Weekends are for the stage.", "He does stand-up. There's a lot of material in watching enterprise software fail in real time."] },
    { qs: ["Something interesting about him?", "Tell me a fact", "Surprise me", "Fun fact?"], as: ["He got AIR 1 in Digit Crack The Code VI, a national cryptic hunt. He's built for puzzles.", "He automated a comedy club's entire spot booking over WhatsApp. 150+ comics, all on Apps Script, spreadsheets and WhatsApp.", "He built the website for Guwahati Comedy Week and performed in 7 of its 12 shows. Engineer by day, comic by night.", "He once shipped a cricket prediction bot on Make that ran during the IPL season. It was disturbingly accurate."] },
    { qs: ["What's his most interesting project?", "Which project stands out?", "Coolest thing he's built?"], as: ["Nothing BOT Comedy, a WhatsApp bot for a Bangalore club built on Twilio + Apps Script. 150+ comics book their own weekly spots through it.", "GenkiFlow IDE, a web IDE with Google Genkit baked in. It generates, refactors and summarizes code, all in the browser with a file system that persists.", "Coffee Mapper, a Flutter app that field agents use to track plantations for the Coffee Development Trust, Koraput. It's live on the Play Store.", "Rx Workspace, a SaaS prescription generator for doctors. Next.js, Supabase, PDF generation and a dictionary of 249k+ medicines."] },
    { qs: ["Is he available for work?", "Can I hire him?", "Does he take freelance?", "Open to projects?"], as: ["Yes, for select freelance work: automation builds, RAG pipelines, Flutter apps. Drop him a line at amrit.dash60@gmail.com.", "He's available for contract automation and AI work. Reach him at amrit.dash60@gmail.com or just try /links.", "He's open to the right projects in automation, AI/RAG and Flutter. Email works best: amrit.dash60@gmail.com.", "Selectively, yes. If you've got a messy ops problem or need an AI pipeline built fast, he's interested."] },
    { qs: ["What is he working on now?", "Current projects?", "What's keeping him busy?"], as: ["Student ops at Contour Education: onboarding, class allocation, attendance and parent comms. 100+ workflows are live across Make, Zapier and n8n.", "Rx Workspace, a SaaS prescription tool for doctors. And a few automation builds for clients on the side.", "Mostly deep in Make.com and n8n at work. Evenings go to tinkering with Genkit and writing comedy bits."] },
    { qs: ["Tell me about his AI work", "What's his AI experience?", "Does he do machine learning?"], as: ["RAG pipelines and agentic AI, mostly on Google Genkit + Vertex AI. Think context-aware Q&A with embeddings and grounded answers.", "His AI work is applied: RAG systems, LLM agents and prompt engineering, all wired into real products. He doesn't do classical ML.", "Genkit is his main AI framework. He's built RAG pipelines with semantic search, embeddings and prompts that resist hallucination."] },
    { qs: ["What's Contour Education?", "Tell me about his current job", "Where does he work?"], as: ["Contour is a tutoring company in Australia. Amrit is in the automation team there, covering everything from student onboarding to billing.", "It's an ed-tech company. He's in the automation team that wires up student registration, class allocation and test updates for parents, using Make + n8n + Apps Script.", "His current job. He's an Internal Product Developer there, and builds the tools and automations behind scheduling, attendance, comms and the CRM."] },
    { qs: ["How did he get into coding?", "How did he start?", "Programming background?"], as: ["He has a B.Tech in CSE. But coding really clicked when he started automating things he was bored of doing by hand.", "A computer science degree, then a HighRadius internship that threw him into Apps Script and SQL. He never looked back.", "First CS in college, then the HighRadius internship, then he fell into automation consulting. Somewhere along the way comedy joined the mix."] },
    { qs: ["Tell me a joke", "Any jokes of Amrit?", "Any jokes?"], as: ["No jokes in the bot, those cost extra. But you can catch Amrit on stage on weekends. DM him for details.", "Jokes are best enjoyed live. Come to a show if you're in BLR. DM Amrit for details.", "Knock knock! Come find out who's there at a comedy show if you're in BLR. DM Amrit for details.", "Weeee! Woooo! Here comes the joke police... no jokes here, anna. Come to a live show if you're in BLR. DM Amrit for details.", "Noooo. You tell me a joke!"] },
    { qs: ["Does he do Flutter?", "Mobile development?", "iOS or Android?"], as: ["Yes, Flutter for both Android and iOS. He shipped Coffee Mapper (it's on the Play Store) and a few internal tools.", "Flutter is his mobile stack. He's also done some SwiftUI for iOS, and built a screen recorder with a PiP overlay.", "Flutter for cross-platform, SwiftUI when it needs to be native iOS. Overlay Recorder is on GitHub if you're curious."] },
    { qs: ["Where did he study?", "What's his education?", "College?", "Did he do engineering?"], as: ["B.Tech in CSE from KIIT University, Bhubaneswar. Schooling at St. Joseph's and DAV Pokhariput in BBSR.", "A computer science degree from KIIT University. Before that, DAV Pokhariput for 11th and 12th, where he also co-organised India's first high-school hackathon.", "KIIT University, BBSR for engineering. He grew up and studied entirely in Bhubaneswar.", "KIIT for his B.Tech in CSE. The hackathon bug bit him before that, with Hack DAV at school, India's first high-school hackathon."] },
    { qs: ["What's Hack DAV?", "Tell me about Hack DAV", "Hackathon background?", "Did he organise any events?"], as: ["While in 11th/12th at DAV Pokhariput, he and a few friends organised Hack DAV, India's first high-school-level hackathon. He's pretty proud of that.", "He co-organised Hack DAV at school, the first high-school hackathon in the country. He built something before he even knew what he was doing.", "A hackathon he helped run at school, before most of his classmates had GitHub accounts. If you're going to automate your life, might as well start early."] },
    { qs: ["How did he get into comedy?", "Comedy origin?", "When did he start stand-up?", "How long has he been doing comedy?"], as: ["He started at open mics in Bhubaneswar and moved cities a lot: Guwahati, Delhi, Lucknow. Bangalore is his main scene now.", "A friend (a fellow comic) was trying to inspire another friend to pursue stand-up, and Amrit got inspired instead. He showed up at open mics and never stopped. He's taken it to almost 9 cities by now.", "By accident. A fellow comic was trying to talk another friend into stand-up, and it worked on Amrit instead. He started in BBSR and mostly plays Bangalore clubs now."] },
    { qs: ["Who has he opened for?", "Notable shows?", "Big gigs?"], as: ["He's opened for Harsh Gujral, Vipul Goyal, Devesh Dikshit, Pratyush Chaubey, Manik Mahna and a few others.", "Manik Mahna is his personal favourite of the comics he's opened for. Also Harsh Gujral, Vipul Goyal, Saikiran and Akash Mehta.", "At Guwahati Comedy Week he performed in 7 of the 12 shows and built their website. He's also opened for Devesh Dikshit, Vipul Goyal and Pratyush Chaubey."] },
    { qs: ["How did he get into automation?", "What got him started?", "Origin story?", "How did coding start for him?"], as: ["Managing interns at HighRadius. He had to write their task lists every single day, so he automated it with Apps Script. That one script grew into a company-wide toolkit.", "Boredom, honestly. At HighRadius he kept doing the same thing repeatedly. Apps Script fixed that. Now he automates things before they become boring.", "He's been into tech since school. Automation clicked when he realised repetitive work is just a workflow waiting to be built."] },
    { qs: ["What does he do at Contour?", "Describe his day at work", "What's his job like?", "Day-to-day?"], as: ["He meets with teams, finds what's slow or repetitive and builds flows to fix it, on Make, Apps Script or HubSpot depending on the job. Then he maintains and tunes them.", "Mostly automation for ops: student onboarding, scheduling, attendance, parent comms, billing. Plus AI experiments like LLM email routing.", "Part builder, part debugger, part advisor. Teams bring their headaches and he figures out what a workflow can solve."] },
    { qs: ["Tell me about Test Made Easy", "What is DTP AI?", "Question paper generator?"], as: ["Teachers upload a photo or PDF of a question. The AI extracts it, formats the LaTeX equations and generates answer options and an answer key. It's live at testmadeeasy.web.app.", "It's built for teachers who make question papers from image scans. It does the messy OCR and LaTeX formatting on its own.", "It can even build LaTeX diagrams for complex question types. Teachers pick the questions and the tool does the formatting. That was the whole point."] },
    { qs: ["Tell me about GenkiFlow", "What is GenkiFlow?", "GenkiFlow IDE?"], as: ["A browser IDE with Google Genkit baked in. It generates, refactors and summarizes code, all in one tab. He started it when AI IDEs were just emerging.", "A passion project. Multi-tab editor, a file system that persists and Genkit AI for code tasks. It's a bit outdated now, but it taught him a lot about building with LLMs.", "Genki means 'lively' in Japanese. The IDE puts LLM flows right inside the editor. The open-source world has mostly caught up, but it was fun to build."] },
    { qs: ["How many years of consulting experience does he have?", "How many years has he worked as a consultant?", "How many years of consulting experience does Amrit have?"], as: ["About 1.5 years as a consultant at HighRadius, plus another year of associate consultant work during his co-op internship. So roughly 2.5 years.", "Roughly 1.5 years as a full consultant at HighRadius, and about a year before that as an associate consultant during his internship. Call it 2 to 2.5 years.", "He spent around 18 months in the consultant role at HighRadius, plus a co-op internship where he was basically an associate consultant. About 2.5 years in total."] },
    { qs: ["What were his other roles at HighRadius?", "Tell me about his other positions at HighRadius", "What else did he do at HighRadius besides consulting?", "Can you tell me more about his roles at HighRadius?"], as: ["He started as a Co-op Intern, became a Consultant and then led the Script Automation team.", "He went from Co-op Intern to Consultant to Script Automation Lead. The work covered client go-lives, Apps Script and internal tools.", "3 roles in 3 years: Co-op Intern, Consultant for client implementations, and Script Automation Lead, where he built the company-wide ASAP toolkit."] },
    { qs: ["What's Amrit's philosophy?", "What principles does Amrit follow?", "What's Amrit's approach to work and life?", "Can you share Amrit's core beliefs?"], as: ["He likes building things that solve real problems, staying curious and keeping it simple. Humour helps too.", "Automate the boring parts, make tech easy for people to use, and never take yourself too seriously.", "He picks real-world use over textbook answers. Fail first, fix fast. At this point it's a personality trait."] },
    { qs: ["What is the admin panel?", "Tell me more about the admin panel", "Is there an admin panel?", "What's the backend to this?"], as: ["Yes, there's an admin panel behind this site. It has its own agent for managing the content and the craziest theme settings.", "Yes, there is an admin panel. It can change everything on this site, and its agent does it from plain language too.", "Yes, the admin panel exists. Ask Amrit for a walkthrough.", "Yes, it exists. You can look at the door here: https://amritos-admin.web.app/ But ya, no access."] },
  ],
  commands: [
    { id: 'whoami',   label: 'whoami',   desc: 'Who Amrit is',      card: 'Amrit Dash, AI & Automation Engineer based in Bangalore.' },
    { id: 'stats',    label: 'stats',    desc: 'Quick numbers',     card: '5 yrs automation · 8 projects shipped · 4 CAA clients live · 150+ bot users · AIR 1 Digit CTC VI' },
    { id: 'stack',    label: 'stack',    desc: 'Tech & tools',      card: 'Automation: Make · Zapier · n8n · Apps Script. AI: Genkit · Vertex. Mobile: Flutter · SwiftUI.' },
    { id: 'links',    label: 'links',    desc: 'Social & contact',  card: 'LinkedIn · GitHub · Instagram · WhatsApp · Email · About.me' },
    { id: 'work',     label: 'work',     desc: 'Work history',      card: 'Contour Education · HighRadius · Axelerant' },
    { id: 'comedy',   label: 'comedy',   desc: 'Stand-up life',     card: 'Observational, tech & work-life edge. Bangalore clubs.' },
    { id: 'projects', label: 'projects', desc: 'Shipped work',      card: 'Test Made Easy · GenkiFlow IDE · Rx Workspace · Coffee Mapper · Nothing BOT Comedy' },
    { id: 'edu',      label: 'edu',      desc: 'Education',         card: 'B.Tech CSE, KIIT University. Hack DAV.' },
    { id: 'origin',   label: 'origin',   desc: 'How he got here',    card: 'Automated intern task lists at HighRadius. Never stopped.' },
    { id: 'clear',    label: 'clear',    desc: 'Restart chat',      card: '' },
  ],
  providers: {
    active: 'gemini',
    byProvider: {
      gemini:     { apiKey: '', model: 'gemini-2.0-flash' },
      openai:     { apiKey: '', model: 'gpt-4o-mini' },
      anthropic:  { apiKey: '', model: 'claude-3-5-sonnet-latest' },
      openrouter: { apiKey: '', model: 'meta-llama/llama-3.1-70b-instruct' },
      mistral:    { apiKey: '', model: 'mistral-small-latest' },
      grok:       { apiKey: '', model: 'grok-3' },
      groq:       { apiKey: '', model: 'llama-3.3-70b-versatile' },
    },
  },
};

const PORTFOLIO_DEFAULTS = {
  hero:       DEFAULT_HERO,
  about:      DEFAULT_ABOUT,
  cards:      DEFAULT_CARDS,
  expertise:  EXPERTISE,
  experience: EXPERIENCE,
  projects:   PROJECTS,
  contact:    DEFAULT_CONTACT,
  media:      DEFAULT_MEDIA,
  cosmetics:  DEFAULT_COSMETICS,
  bot:        DEFAULT_BOT,
};

/* Admin override layer — the dashboard publishes content to localStorage; the
   live site reads the preview snapshot (unsaved live-preview) if present, else
   the published snapshot, else the built-in defaults above. On Firebase
   migration this single read becomes a Firestore content/published listener. */
const _isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);
/* Keys that would walk the prototype chain instead of own data. `over` is
   untrusted (parsed from localStorage), so skip them to avoid prototype
   pollution and keep the merge to plain own-properties only. */
const _UNSAFE_KEY = (k) => k === '__proto__' || k === 'constructor' || k === 'prototype';
function _deepMerge(base, over) {
  if (!_isPlain(over)) return over === undefined ? base : over;
  if (!_isPlain(base)) return JSON.parse(JSON.stringify(over));
  const out = { ...base };
  for (const k of Object.keys(over)) {
    if (_UNSAFE_KEY(k)) continue;
    const bVal = base[k];
    const oVal = over[k];
    // Empty arrays from Firestore/cache must not wipe seeded defaults on first paint.
    if (Array.isArray(oVal) && oVal.length === 0 && Array.isArray(bVal) && bVal.length > 0) {
      out[k] = bVal;
      continue;
    }
    out[k] = _deepMerge(bVal, oVal);
  }
  return out;
}

function _coerceExperience(arr) {
  const fn = window.SHARED_SCHEMA && window.SHARED_SCHEMA.coerceExperienceArray;
  return fn ? fn(arr) : arr;
}
const _COLLECTION_KEYS = ['expertise', 'experience', 'projects', 'cards'];

function _normalizeSiteContent(content) {
  if (!content || typeof content !== 'object') return content;
  _COLLECTION_KEYS.forEach((k) => {
    const arr = content[k];
    const fb = PORTFOLIO_DEFAULTS[k];
    if ((!Array.isArray(arr) || arr.length === 0) && Array.isArray(fb) && fb.length > 0) {
      content[k] = JSON.parse(JSON.stringify(fb));
    }
  });
  const about = content.about;
  if (about) {
    const coerce = (window.SHARED_SCHEMA && window.SHARED_SCHEMA.coerceImpactArray)
      || ((v, fb) => (Array.isArray(v) && v.length ? v : Array.isArray(fb) ? fb : []));
    const fallback = (DEFAULT_ABOUT && DEFAULT_ABOUT.impact) || [];
    about.impact = coerce(about.impact, fallback);
  }
  return content;
}

function _withExperienceNorm(content) {
  if (!content) return content;
  _normalizeSiteContent(content);
  if (Array.isArray(content.experience)) content.experience = _coerceExperience(content.experience);
  const normCos = window.SHARED_SCHEMA && window.SHARED_SCHEMA.normalizeCosmetics;
  if (normCos && content.cosmetics) {
    content.cosmetics = normCos(content.cosmetics, DEFAULT_COSMETICS);
  }
  return content;
}

/* Synchronous first paint: defaults merged with the last cached published
   snapshot (localStorage). Firestore then hydrates/streams the live copy via
   subscribeContent() below — so the page renders instantly, then updates live. */
const LIVE_CACHE = 'amritos.published.cache';
let _override = null;
try {
  _override = JSON.parse(
    localStorage.getItem('amritos.preview') ||      // admin live-preview (iframe)
    localStorage.getItem(LIVE_CACHE) ||             // last Firestore snapshot cached
    localStorage.getItem('amritos.published') ||    // legacy local publish
    'null'
  );
} catch (e) { /* keep defaults */ }
const PORTFOLIO_CONTENT = _withExperienceNorm(_override ? _deepMerge(PORTFOLIO_DEFAULTS, _override) : JSON.parse(JSON.stringify(PORTFOLIO_DEFAULTS)));

window.PORTFOLIO_DEFAULTS = PORTFOLIO_DEFAULTS;
window.PORTFOLIO_CONTENT  = PORTFOLIO_CONTENT;
window.LLM_PROVIDERS      = LLM_PROVIDERS;

/* Lighten/darken a hex accent toward white/black. tone is 0–100 (50 = neutral);
   < 50 darkens, > 50 lightens, up to ~60% toward the target. Used so the admin's
   "accent brightness" slider can fine-tune the shade for light vs dark mode. */
window.toneAccent = function (hex, tone) {
  try {
    if (typeof tone !== 'number') tone = 50;
    hex = (hex || '#c8e856').trim();
    const m = hex.replace('#', '');
    const f = m.length === 3 ? m.split('').map((c) => c + c).join('') : m;
    let r = parseInt(f.slice(0, 2), 16), g = parseInt(f.slice(2, 4), 16), b = parseInt(f.slice(4, 6), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) return hex;
    const amt = Math.min(1, Math.abs(tone - 50) / 50) * 0.6;
    const t = tone < 50 ? 0 : 255;
    const h = (n) => Math.round(n + (t - n) * amt).toString(16).padStart(2, '0');
    return '#' + h(r) + h(g) + h(b);
  } catch (e) { return hex || '#c8e856'; }
};

/* Color-changing favicons. Two distinct dynamic marks, both tint to the live
   accent:
   - buildFavicon (PORTFOLIO): a pixel "AD" monogram that ALSO follows light/dark
     mode — light: accent tile + dark initials; dark: dark tile + accent initials.
   - buildOsWindowFavicon (ADMIN): the retro terminal window — dark tile, accent
     window with traffic-light "close" dots and a >_ prompt.
   The portfolio and admin consoles each apply their own. */
window.buildFavicon = function (accent, theme) {
  // Pixel "AD" monogram (run-length merged + crispEdges so it stays sharp).
  // 6-wide glyphs with 2px stems but single-pixel bars — bold, not heavy.
  const A = ['011110', '110011', '110011', '111111', '110011', '110011', '110011'];
  const D = ['111110', '110011', '110011', '110011', '110011', '110011', '111110'];
  const p = 2, y0 = 9;
  let cells = '';
  const draw = (g, ox) => {
    for (let row = 0; row < g.length; row++) {
      let c = 0;
      while (c < g[row].length) {
        if (g[row][c] === '1') {
          let run = 1;
          while (c + run < g[row].length && g[row][c + run] === '1') run++;
          cells += "%3Crect x='" + (ox + c * p) + "' y='" + (y0 + row * p) + "' width='" + (run * p) + "' height='" + p + "'/%3E";
          c += run;
        } else c++;
      }
    }
  };
  draw(A, 3); draw(D, 3 + 7 * p);
  // Mode-dynamic: dark mode = dark tile + accent initials; light mode = accent
  // tile + dark initials.
  const dark = theme !== 'light';
  const tile = encodeURIComponent(dark ? '#0c0d0a' : (accent || '#c8e856'));
  const ink = encodeURIComponent(dark ? (accent || '#c8e856') : '#0c0d0a');
  return "data:image/svg+xml,"
    + "%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' shape-rendering='crispEdges'%3E"
    + "%3Crect width='32' height='32' rx='7' fill='" + tile + "'/%3E"
    + "%3Cg fill='" + ink + "'%3E" + cells + "%3C/g%3E"
    + "%3C/svg%3E";
};
window.buildOsWindowFavicon = function (accent) {
  const a = encodeURIComponent(accent || '#c8e856');
  return "data:image/svg+xml,"
    + "%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E"
    + "%3Crect width='32' height='32' rx='7' fill='%230c0d0a'/%3E"           // dark tile
    + "%3Crect x='6' y='7' width='20' height='18' rx='3' fill='" + a + "'/%3E" // accent window
    + "%3Crect x='7.6' y='12.4' width='16.8' height='11' rx='1.6' fill='%230c0d0a'/%3E" // body
    + "%3Ccircle cx='9.5' cy='9.7' r='1.05' fill='%230c0d0a'/%3E"            // close dots
    + "%3Ccircle cx='12.7' cy='9.7' r='1.05' fill='%230c0d0a'/%3E"
    + "%3Ccircle cx='15.9' cy='9.7' r='1.05' fill='%230c0d0a'/%3E"
    + "%3Cpath d='M10.3 16.4l2.2 1.9-2.2 1.9' fill='none' stroke='" + a + "' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E" // prompt
    + "%3Crect x='14' y='19.4' width='4.6' height='1.5' rx='.75' fill='" + a + "'/%3E"
    + "%3C/svg%3E";
};
window.applyFavicon = function (accent, kind, theme) {
  try {
    const build = kind === 'os-window' ? window.buildOsWindowFavicon : window.buildFavicon;
    let link = document.querySelector("link[rel='icon']");
    if (!link) { link = document.createElement('link'); link.setAttribute('rel', 'icon'); document.head.appendChild(link); }
    link.setAttribute('href', build(accent, theme));
  } catch (e) { /* non-fatal */ }
};

/* Apply cosmetics to :root synchronously — boot splash, admin preview postMessage,
   and React both call this so accent/wallpaper/vignette/fonts update without reload. */
window.applyCosmeticsToRoot = function applyCosmeticsToRoot(cos, opts) {
  opts = opts || {};
  const _schema = window.SHARED_SCHEMA || {};
  const _raw = (cos && typeof cos === 'object') ? cos : {};
  const _cos = _schema.resolveEffectiveCosmetics ? _schema.resolveEffectiveCosmetics(_raw) : _raw;
  const _root = document.documentElement;
  const _toned = window.toneAccent(_cos.accent || '#c8e856', typeof _cos.accentTone === 'number' ? _cos.accentTone : 50);
  _root.style.setProperty('--accent-raw', _toned);
  _root.style.setProperty('--cursor-color', _cos.cursorColor || _toned);
  if (typeof _cos.fontScale === 'number') _root.style.setProperty('--font-scale', (_cos.fontScale / 100).toString());
  _root.style.setProperty('--glow', ((typeof _cos.glow === 'number' ? _cos.glow : 100) / 100).toString());
  const _glass = typeof _cos.uiGlassOpacity === 'number' ? _cos.uiGlassOpacity : 0;
  // 0 = opaque panels (100% bg mix); 100 = strong glass (8% bg mix, heavy blur)
  const _glassMix = Math.max(8, Math.round(100 - (_glass / 100) * 92));
  _root.style.setProperty('--ui-glass-mix', _glassMix + '%');
  _root.style.setProperty('--ui-glass-blur', Math.round((_glass / 100) * 24) + 'px');
  _root.style.setProperty('--glass-bg-card', 'color-mix(in oklab, var(--bg-card) ' + _glassMix + '%, transparent)');
  _root.style.setProperty('--glass-bg-elev', 'color-mix(in oklab, var(--bg-elev) ' + _glassMix + '%, transparent)');
  _root.style.setProperty('--glass-titlebar', 'color-mix(in oklab, var(--titlebar-solid) ' + _glassMix + '%, transparent)');
  _root.dataset.scanlines = _cos.scanlines === false ? 'off' : 'on';
  _root.dataset.barLight = _cos.menuBarLight || 'accent';
  _root.dataset.barDark = _cos.menuBarDark || 'dark';
  if (_cos.type && _cos.type !== 'default') _root.dataset.type = _cos.type; else delete _root.dataset.type;
  if (_cos.headingFont && _cos.headingFont !== 'match') _root.dataset.heading = _cos.headingFont; else delete _root.dataset.heading;
  if (_cos.tracking && _cos.tracking !== 'normal') _root.dataset.tracking = _cos.tracking; else delete _root.dataset.tracking;
  _root.dataset.bg = (() => {
    const raw = _cos.bgPattern || 'grid';
    const schema = window.SHARED_SCHEMA || {};
    const allowed = schema.BG_PATTERNS || [];
    const legacy = schema.LEGACY_BG_PATTERNS || { scan: 'grid', starfield: 'cosmos', pulse: 'aurora', smoke: 'nebula', halftone: 'dots', radar: 'circuits' };
    if (allowed.includes(raw)) return raw;
    return legacy[raw] || 'grid';
  })();
  if (_cos.radius && _cos.radius !== 'soft') _root.dataset.radius = _cos.radius; else delete _root.dataset.radius;
  if (typeof window.applyWallpaperCosmetics === 'function') {
    window.applyWallpaperCosmetics(_root, _cos, _toned);
  } else if (_schema.applyWallpaperVarsToRoot) {
    _schema.applyWallpaperVarsToRoot(_root, _cos, _toned);
  } else {
    const _bright = typeof _cos.wallpaperBrightness === 'number' ? _cos.wallpaperBrightness : 50;
    const _intense = typeof _cos.wallpaperIntensity === 'number' ? _cos.wallpaperIntensity : 50;
    const _useAccent = _cos.wallpaperUseAccent !== false;
    const _wpColor = _useAccent ? _toned : (_cos.wallpaperColor || _toned);
    _root.style.setProperty('--wallpaper-color', _wpColor);
    _root.style.setProperty('--wp-opacity', (0.15 + (_bright / 100) * 0.85).toString());
    _root.style.setProperty('--wp-size', Math.round(56 - (_intense / 100) * 44) + 'px');
    _root.style.setProperty('--wp-field-size', Math.round(480 - (_intense / 100) * 360) + 'px');
  }
  if (_schema.applyWallpaper2VarsToRoot) {
    _schema.applyWallpaper2VarsToRoot(_root, _cos, _toned);
  }
  let _isPreview = false;
  try { _isPreview = new URLSearchParams(location.search).has('adminpreview'); } catch (e) {}
  const themeMode = opts.theme || (_cos.theme === 'light' ? 'light' : 'dark');
  const _explicit = localStorage.getItem('amritos.theme.explicit') === '1';
  if (_cos.theme && (_isPreview || !_explicit || opts.forceTheme)) {
    _root.dataset.theme = themeMode === 'light' ? 'light' : 'dark';
  }
  if (window.applyFavicon) window.applyFavicon(_toned, null, _root.dataset.theme === 'light' ? 'light' : 'dark');
  // Vignette overlay ink is theme-dependent — apply after dataset.theme is settled.
  const _vigFinal = _schema.resolveVignetteCosmetics ? _schema.resolveVignetteCosmetics(_cos) : null;
  if (_vigFinal && _schema.applyWallpaperVignetteStyle) {
    const _resolvedTheme = _root.dataset.theme === 'light' ? 'light' : 'dark';
    _schema.applyWallpaperVignetteStyle(_root, _vigFinal.direction, _vigFinal.intensity, _resolvedTheme);
  }
};
try {
  window.applyCosmeticsToRoot((PORTFOLIO_CONTENT && PORTFOLIO_CONTENT.cosmetics) || {});
} catch (e) { /* non-fatal */ }
window.mergeContent = (over) => _withExperienceNorm(over ? _deepMerge(PORTFOLIO_DEFAULTS, over) : JSON.parse(JSON.stringify(PORTFOLIO_DEFAULTS)));

/* Live content subscription. If Firebase is present (and we're not inside the
   admin's preview iframe, which is driven by localStorage), stream
   content/published and invoke cb(mergedContent) on every change. Returns an
   unsubscribe fn. No-op (returns null) when Firebase isn't loaded. */
window.subscribeContent = function (cb) {
  try {
    const inPreview = new URLSearchParams(location.search).has('adminpreview');
    if (inPreview) {
      // Live preview: the admin console (often a *different origin*, where
      // localStorage isn't shared) streams the current draft/published snapshot
      // to this iframe via postMessage. Apply each one so theme, accent, fonts
      // and content update in real time before publishing — no reload, and no
      // reverting to the last published copy.
      const handler = (ev) => {
        const d = ev && ev.data;
        if (d && d.type === 'amritos:preview' && d.content) {
          const merged = window.mergeContent(d.content);
          // Cache on the portfolio origin so <head> first-paint can read vignette/wallpaper on reload.
          try { localStorage.setItem('amritos.preview', JSON.stringify(d.content)); } catch (e) { /* quota */ }
          // Paint cosmetics immediately — don't wait for React commit (appearance sliders).
          try {
            if (window.applyCosmeticsToRoot && merged.cosmetics) {
              window.applyCosmeticsToRoot(merged.cosmetics, { forceTheme: true });
            }
          } catch (e) { /* non-fatal */ }
          cb(merged);
        }
      };
      window.addEventListener('message', handler);
      // Tell the parent we're ready so it pushes the first snapshot immediately.
      try { if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'amritos:preview-ready' }, '*'); } catch (e) {}
      return () => window.removeEventListener('message', handler);
    }
    if (!window.fb || !window.fb.db) return null;
    return window.fb.db.doc('content/published').onSnapshot((snap) => {
      if (!snap.exists) return;
      const data = snap.data() || {};
      const payload = data.content || data;           // tolerate {content:{...}} or flat
      try { localStorage.setItem(LIVE_CACHE, JSON.stringify(payload)); } catch (e) {}
      const merged = window.mergeContent(payload);
      // Paint cosmetics immediately on publish — same as admin preview postMessage.
      try {
        if (window.applyCosmeticsToRoot && merged.cosmetics) {
          window.applyCosmeticsToRoot(merged.cosmetics);
        }
      } catch (e) { /* non-fatal */ }
      cb(merged);
    }, (err) => console.warn('[content] live subscribe failed', err && err.message));
  } catch (e) { return null; }
};

/* Back-compat shim: portfolio app.jsx still destructures from PORTFOLIO_DATA. */
window.PORTFOLIO_DATA = {
  EXPERIENCE: PORTFOLIO_CONTENT.experience,
  EXPERTISE:  PORTFOLIO_CONTENT.expertise,
  PROJECTS:   PORTFOLIO_CONTENT.projects,
  SOCIALS:    (PORTFOLIO_CONTENT.contact && PORTFOLIO_CONTENT.contact.socials) || SOCIALS,
};

/* =====================================================
   HOOKS
   ===================================================== */

function useTime() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function useReveal() {
  // Reveal logic now lives as a vanilla one-shot observer at the bottom of index.html
  // so re-renders don't cycle the observer. This hook is kept for compat but is a no-op.
}

function sectionScrollTop(el, root) {
  const elRect = el.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  return root.scrollTop + (elRect.top - rootRect.top);
}

function useActiveSection(ids) {
  const [active, setActive] = useState(ids[0]);
  useEffect(() => {
    let raf = 0;
    let detach = () => {};
    const bind = () => {
      detach();
      const root = document.querySelector('.os-root');
      if (!root) return false;
      const update = () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const sections = ids
            .map((id) => ({ id, el: document.getElementById(id) }))
            .filter((s) => s.el);
          if (!sections.length) return;
          const line = root.scrollTop + root.clientHeight * 0.32;
          let current = sections[0].id;
          for (const s of sections) {
            if (sectionScrollTop(s.el, root) <= line) current = s.id;
          }
          setActive(current);
        });
      };
      root.addEventListener('scroll', update, { passive: true });
      window.addEventListener('hashchange', update);
      window.addEventListener('resize', update);
      window.addEventListener('amritos:scroll-sync', update);
      update();
      detach = () => {
        cancelAnimationFrame(raf);
        root.removeEventListener('scroll', update);
        window.removeEventListener('hashchange', update);
        window.removeEventListener('resize', update);
        window.removeEventListener('amritos:scroll-sync', update);
      };
      return true;
    };
    // The page is built anew after every splash, the restart after the Big Bang included.
    const onReady = () => { bind(); };
    window.addEventListener('amritos:content-ready', onReady);
    const mo = new MutationObserver(() => { if (bind()) mo.disconnect(); });
    if (!bind()) mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      detach();
      mo.disconnect();
      window.removeEventListener('amritos:content-ready', onReady);
    };
  }, [ids.join(',')]);
  return active;
}

window.PORTFOLIO_HOOKS = { useTime, useReveal, useActiveSection };

/* The part of a loaded image that is not transparent, as fractions { x, y, w, h } of it, so
   that blank edges saved into a file are never shown. The whole image when there are none, or
   when it cannot be read (an image of another site without CORS). Used by both pages. */
window.imageBox = function (img) {
  const whole = { x: 0, y: 0, w: 1, h: 1 };
  try {
    const scale = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    let [left, top, right, bottom] = [w, h, -1, -1];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (data[(y * w + x) * 4 + 3] < 128) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (right < 0) return whole;
    return { x: left / w, y: top / h, w: (right - left + 1) / w, h: (bottom - top + 1) / h };
  } catch (e) { return whole; }
};
/* Styles that show only `box` of an image, in a parent that has the shape of the box. */
window.imageBoxStyle = ({ x, y, w, h }) => ({
  position: 'absolute', maxWidth: 'none', maxHeight: 'none',
  width: 100 / w + '%', height: 100 / h + '%', left: (-x / w) * 100 + '%', top: (-y / h) * 100 + '%',
});

/* White or black, whichever shows an image without a background better; null when it has one.
   `box` is its part that is not blank, from imageBox. */
window.imageBackdrop = function (img, box) {
  try {
    const n = 48;
    const canvas = document.createElement('canvas');
    canvas.width = n; canvas.height = n;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const [w, h] = [img.naturalWidth, img.naturalHeight];
    ctx.drawImage(img, box.x * w, box.y * h, box.w * w, box.h * h, 0, 0, n, n);
    return window.SHARED_SCHEMA.backdropOf(ctx.getImageData(0, 0, n, n).data);
  } catch (e) { return null; } // an image of another site that cannot be read
};

/* What goes behind a picture on a folder, as { box, ratio, background, isLogo }: its own edges
   drawn out to both sides, so a square or rounded picture has no empty corners or bars. A logo
   without a background of its own gets white or black. */
window.folderLook = function (img) {
  const box = window.imageBox(img);
  const [w, h] = [img.naturalWidth * box.w, img.naturalHeight * box.h];
  const logo = () => ({ box, ratio: w / h || 1, background: window.imageBackdrop(img, box), isLogo: true });
  // Without the outermost pixels, which are often half see-through: they would show as a line, and
  // could pass for an edge without a colour.
  const inner = { x: box.x + box.w * 0.015, y: box.y + box.h * 0.015, w: box.w * 0.97, h: box.h * 0.97 };
  try {
    const n = 24;
    const canvas = document.createElement('canvas');
    canvas.width = n; canvas.height = n;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, inner.x * img.naturalWidth, inner.y * img.naturalHeight, w * 0.97, h * 0.97, 0, 0, n, n);
    const { data } = ctx.getImageData(0, 0, n, n);
    const isSolid = (x, y) => data[(y * n + x) * 4 + 3] > 240;
    const spots = Array.from({ length: n * n }, (_, i) => [i % n, Math.floor(i / n)]);
    if (spots.filter(([x, y]) => isSolid(x, y)).length < n * n * 0.75) return logo();
    const edges = ctx.createImageData(2, n);
    for (const [side, column] of [[0, 0], [1, n - 1]]) {
      const rows = spots.filter(([x, y]) => x === column && isSolid(x, y)).map(([, y]) => y);
      if (!rows.length) return logo();
      for (let y = 0; y < n; y += 1) {
        // A rounded corner takes the colour of the nearest row that has one.
        const row = rows.reduce((best, one) => (Math.abs(one - y) < Math.abs(best - y) ? one : best));
        const from = (row * n + column) * 4;
        edges.data.set([data[from], data[from + 1], data[from + 2], 255], (y * 2 + side) * 4);
      }
    }
    canvas.width = 2;
    ctx.putImageData(edges, 0, 0);
    return { box: inner, ratio: w / h || 1, background: `url(${canvas.toDataURL()}) center / 100% 100%`, isLogo: false };
  } catch (e) { /* an image of another site that cannot be read */ }
  return logo();
};

/* Resolves once the page has loaded and has nothing else to do; never for visitors who save data.
   Storage takes seconds to answer, so folder pictures start then, before anyone scrolls to them. */
window.whenPageIdle = new Promise((resolve) => {
  if (navigator.connection && navigator.connection.saveData) return;
  const idle = () => (window.requestIdleCallback ? window.requestIdleCallback(resolve, { timeout: 2000 }) : setTimeout(resolve, 500));
  if (document.readyState === 'complete') idle();
  else window.addEventListener('load', idle, { once: true });
});

/* The picture on the front of a folder, always whole. The parent's CSS gives it its size.
   `isFilling`: for the small square tiles of the admin. A picture with its own background fills
   the tile and loses a little at the edges; a logo or a very wide picture stays whole. */
window.FolderPicture = function ({ src, className, alt = '', isFilling }) {
  // Both are kept with the picture they belong to, so a new one starts without them. An effect that
  // cleared them instead would run after a picture from the cache has loaded, and take its look away.
  const [loaded, setLoaded] = React.useState({ src: '', look: null });
  const [plainSrc, setPlainSrc] = React.useState(''); // the host does not allow reading the image
  const look = loaded.src === src ? loaded.look : null;
  const isPlain = !!src && plainSrc === src;
  const [isEarly, setIsEarly] = React.useState(false);
  React.useEffect(() => {
    let isGone = false;
    window.whenPageIdle.then(() => { if (!isGone) setIsEarly(true); });
    return () => { isGone = true; };
  }, []);
  const inset = look && look.isLogo ? '8%' : 0;
  const isCover = isFilling && look && !look.isLogo && look.ratio > .5 && look.ratio < 2;
  return (
    <span className={className} style={{ containerType: 'size', background: (look && look.background) || undefined }}>
      <span style={{
        position: 'absolute', inset, margin: 'auto', overflow: 'hidden',
        ...(isCover ? { inset: 'auto', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', aspectRatio: look.ratio, width: `max(100cqw, ${100 * look.ratio}cqh)` } : look ? { aspectRatio: look.ratio, width: `min(${inset ? 84 : 100}cqw, ${(inset ? 84 : 100) * look.ratio}cqh)`, height: 'auto' } : {}),
      }}>
        {src && <img key={src + isPlain} src={src} alt={alt} loading={isEarly ? 'eager' : 'lazy'} decoding="async" fetchpriority="low" crossOrigin={isPlain ? undefined : 'anonymous'}
          style={look ? window.imageBoxStyle(look.box) : { width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
          onLoad={(e) => setLoaded({ src, look: isPlain ? null : window.folderLook(e.currentTarget) })} onError={() => setPlainSrc(src)} />}
      </span>
    </span>
  );
};

/* How a project window is laid out: 'side' (image beside the text) or 'stacked' (image on top).
   `project.layout` is 'side', 'stacked' or 'auto'. Without it, the picks below count for the
   projects that are older than the field. All others go by the image, once its `size`
   ({ ratio, width }) is known: only a wide and large one gets the full width. Null until then. */
window.PROJECT_LAYOUT_PICKS = {
  // detailed screens and very wide banners
  ...Object.fromEntries(['srted', 'spot-solutions', 'amrit-os-portfolio', 'live-house', 'money-matters', 'coffee-dashboard',
    'test-made-easy', 'rx-workspace', 'genkiflow', 'asap-cg'].map((id) => [id, 'stacked'])),
  // logos, posters and photos
  ...Object.fromEntries(['split-now', 'coffee-mapper', 'desktopia', 'aircursor-plus', 'overlay-recorder', 'nbc', 'kunsquad', 'make',
    'devfest-app', 'dev-expo', 'miss-lily', 'bookers', 'gcw'].map((id) => [id, 'side'])),
};
window.projectLayout = function (project, size) {
  const wanted = project.layout || window.PROJECT_LAYOUT_PICKS[project.id];
  if (wanted === 'side' || wanted === 'stacked') return wanted;
  if (!size) return null;
  return size.ratio >= 1.7 && size.width >= 900 ? 'stacked' : 'side';
};

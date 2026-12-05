(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanI18n = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const supported = ["en", "sv", "no", "zh-CN"];
  const messages = {
    en: {
      "nav.about": "About Us", "nav.people": "People", "nav.contact": "Contact", "nav.ventures": "Ventures",
      "nav.resume": "Joe Sun →", "nav.home": "Home", "nav.account": "Account",
      "nav.achievements": "Achievements", "nav.experience": "Experience", "nav.skills": "Skills", "nav.education": "Education",
      "language.label": "Language", "theme.dark": "Switch to dark mode", "theme.light": "Switch to light mode",
      "home.title": "Forever Young (fyelan.com) — Playful AI Games & Living Digital Gifts",
      "home.description": "Forever Young (fyelan.com) is an independent software studio building AI-generated multiplayer party games and interactive 2D/3D character gifts.",
      "home.hero.title": "Software built with <span class=\"hero-highlight\">élan</span> — games, characters &amp; shared joy.",
      "home.hero.description": "Forever Young is an independent software studio crafting playful AI-native experiences: instant custom multiplayer party games and living 2D/3D digital companions you can turn into songs, stories, and gifts.",
      "home.people.lead": "An independent studio founded in Sweden, combining full-stack engineering with creative AI product experiments.",
      "home.person.description": "AI application developer and backend/full-stack engineer based in Stockholm, with 6+ years building business-critical systems in C#/.NET, ASP.NET, and SQL Server across Norway and Sweden. Also works with React/TypeScript, RabbitMQ/Docker, and AI agent development. 2× 2026 Hackathon Award winner.",
      "home.person.cta": "Personal Page & Resume →",
      "home.hero.explore": "Explore Upcoming Ventures", "home.hero.meet": "Meet the Founder", "home.hero.resume": "Resume (/joe)",
      "home.ventures.title": "Two creative platforms currently in the works",
      "home.ventures.lead": "Both projects share one mission: lower the barrier between imagination and playable, shareable software—without losing engineering rigor.",
      "home.about.title": "Why ‘Forever Young’ & fy-élan?", "home.people.title": "The builder behind Forever Young",
      "home.contact.title": "Get in touch with Forever Young", "home.contact.lead": "Reach out for collaborations, early access to our upcoming prototypes, event inquiries, or engineering opportunities.",
      "home.about.lead": "Élan means vital momentum, spirit, and flair. Forever Young was founded on the belief that technology is best when it preserves curiosity, sparks laughter among friends, and turns creativity into lasting memories.",
      "home.playful.title": "Playful by Design", "home.playful.body": "From tabletop classics and party games to expressive digital avatars, we build software people open for joy—not just chores.",
      "home.engineering.title": "Full-Stack Engineering", "home.engineering.body": "Playful products still need serious infrastructure: isolated execution, reliable databases, real-time state sync, and clean cloud deployment.",
      "home.share.title": "Built to Share", "home.share.body": "Every creation—from a custom five-minute game room to an animated birthday egg—is designed to travel through one link.",
      "home.roadmap.label": "UPCOMING VENTURES · ROADMAP", "home.game.title": "PromptPlay — Custom AI Party Game Arena",
      "home.game.description": "Describe what you want to play and its rules—from Gomoku, Go, and Sudoku to arcade games or social deduction. PromptPlay turns the idea into a custom game.",
      "home.game.feature1": "Generate custom mechanics, twists, and scoring rules from a prompt.", "home.game.feature2": "Launch the game in an isolated sandbox with one click.",
      "home.game.feature3": "Invite friends with an instant room link, then play or remix shared games.",
      "home.gift.title": "AnimaGift — Living Characters, Songs & Stories",
      "home.gift.description": "Create and save a digital character—a person, pet, idol, animal, or even an egg. Bring it to life with music, stories, and 2D or 3D animation.",
      "home.gift.feature1": "Build a character and save it as a reusable digital keepsake.", "home.gift.feature2": "Create songs and short stories shaped around the character.",
      "home.gift.feature3": "Make interactive animated scenes to enjoy or share as a gift.",
      "home.idea1.status": "Idea 01 · In Architecture", "home.idea2.status": "Idea 02 · In Concept",
      "home.lab": "LAB PREVIEW", "home.demo.game": "Party Game", "home.demo.board": "Board Remix", "home.demo.gift": "Living Gift",
      "home.demo.game.status": "Venture 01 · PromptPlay", "home.demo.board.status": "Venture 01 · Classic Remix", "home.demo.gift.status": "Venture 02 · AnimaGift",
      "home.demo.game.output": "<strong>Prompt:</strong> “Create a 6-player hidden-role space cabin party game with 90-second rounds and a live scoreboard.”<br><br><strong>Output:</strong> Room <code>fyelan.com/r/k9x2</code> is ready → isolated runtime with real-time WebSocket sync.",
      "home.demo.board.output": "<strong>Prompt:</strong> “Play Gomoku on a 15×15 board where every fifth turn places a random frost tile.”<br><br><strong>Output:</strong> Shareable game link created → synced two-player turns and match replay.",
      "home.demo.gift.output": "<strong>Avatar:</strong> A golden egg wearing tiny headphones and a scarf.<br><br><strong>Gift:</strong> An original birthday song and 3D dance, packaged as one shareable greeting.",
      "resume.job.backend.title": "Backend Developer", "resume.job.backend.description": "Backend development for a large event-management platform built with C#, .NET, ASP.NET, Entity Framework, and SQL Server.",
      "resume.job.backend.bullet1": "Designed Public API endpoints with access controls and tenant-scoped authorization.",
      "resume.job.backend.bullet2": "Built email and SMS workflows with RabbitMQ and Docker-based services.",
      "resume.job.backend.bullet3": "Moved legacy features to the current service architecture and migrated database schemas with EF.",
      "resume.job.backend.bullet4": "Delivered reporting, document generation, and third-party integrations.",
      "resume.job.backend.bullet5": "Worked with code review, xUnit tests, and CI/CD using Git, Bitbucket, and Jira.",
      "resume.job.system.title": "System Developer", "resume.job.system.description": "Full-stack development for a product platform covering payments, logistics, and analytics.",
      "resume.job.system.bullet1": "Integrated payment providers and built recurring-payment flows.", "resume.job.system.bullet2": "Built inventory, logistics, and business-intelligence reporting features.",
      "resume.job.fullstack.title": "Full Stack Developer", "resume.job.fullstack.description": "Contract full-stack development across two projects.",
      "resume.job.fullstack.bullet1": "Migrated relational data models to a document database.", "resume.job.fullstack.bullet2": "Built a React application and helped develop a community quiz platform with forums and messaging.",
      "resume.job.web.title": "Web Developer", "resume.job.web.description": "Contract web development for clients, from marketing websites to an online conference platform.",
      "privacy.section1.title": "1. Static Informational Website", "privacy.section1.body": "fyelan.com is an informational studio and portfolio website. We do not use invasive advertising trackers or sell personal data. Only standard local browser preferences, such as your theme and language choices, are kept on your device.",
      "privacy.section2.title": "2. Email Communications", "privacy.section2.body": "Messages sent to our listed email addresses are used only to respond to your inquiry.",
      "privacy.section3.title": "3. Upcoming Products", "privacy.section3.body": "Product-specific terms for user prompts, game rooms, and saved digital characters will be published before public launch.",
      "privacy.section4.title": "4. Contact", "privacy.section4.body": "Questions about privacy or legal notices can be sent to info@fyelan.com.",
      "privacy.title": "Privacy & Legal — Forever Young (fyelan.com)", "privacy.heading": "Privacy Policy & Terms",
      "resume.title": "Dongping Joe Sun — AI Application Developer | Forever Young", "resume.summary": "SUMMARY",
      "resume.summary.body": "AI application developer and backend engineer with 6+ years in C#/.NET, ASP.NET and SQL Server, modernising business-critical systems across Norway and Sweden. Experienced with React, TypeScript, Angular, service integration, messaging, Docker, and AI-assisted development. 1st Place at Safe & Healthy Workplace Hackathon 2026 and 2nd Place at Databricks World Tour Stockholm.",
      "resume.award.databricks.title": "2nd Place & Showcase Demo — Databricks World Tour Stockholm", "resume.award.databricks.body": "Won second place and was invited to present a construction digital twin prototype at Databricks World Tour Stockholm. It combines site images and project data to compare plans with actual progress and support inspections.",
      "resume.award.databricks.bullet1": "Built an AI-assisted inspection workflow that turns drawings and project requirements into structured checklists.", "resume.award.databricks.bullet2": "Recommended inspection methods and equipment, and guided engineers on what to check and document on site.",
      "resume.award.safety.title": "1st Place — Safe & Healthy Workplace Hackathon 2026", "resume.award.safety.body": "Part of the winning team that built an AI workplace-safety prototype with multimodal input, structured risk assessment, and retrieval-based guidance. Also took part in several 2Hero AI hackathons in 2026.",
      "resume.older.title": "Software Development, Business Intelligence & Commercial Roles", "resume.older.body": "Database development, .NET backend maintenance, and Nordic travel planning at Goat Travel in Stockholm. Earlier, managed a division at Zheshang Insurance in Hangzhou, covering actuarial modelling, business control, financial reporting, and claims analysis. Began in e-commerce customer service and international travel operations.",
      "resume.achievements": "Achievements", "resume.experience": "Professional Experience", "resume.education": "Education"
    },
    sv: {
      "nav.about": "Om oss", "nav.people": "Personer", "nav.contact": "Kontakt", "nav.ventures": "Projekt",
      "nav.resume": "Joe Sun →", "nav.home": "Hem", "nav.account": "Konto",
      "nav.achievements": "Utmärkelser", "nav.experience": "Erfarenhet", "nav.skills": "Kompetenser", "nav.education": "Utbildning",
      "language.label": "Språk", "theme.dark": "Byt till mörkt läge", "theme.light": "Byt till ljust läge",
      "home.title": "Forever Young (fyelan.com) — Lekfulla AI-spel och levande digitala gåvor",
      "home.description": "Forever Young (fyelan.com) är en oberoende mjukvarustudio som skapar AI-genererade multiplayer-sällskapsspel och interaktiva digitala 2D- och 3D-karaktärer.",
      "home.hero.title": "Mjukvara med <span class=\"hero-highlight\">élan</span> — spel, karaktärer och gemensam glädje.",
      "home.hero.description": "Forever Young är en oberoende mjukvarustudio som skapar lekfulla AI-upplevelser: anpassade multiplayer-sällskapsspel och levande digitala följeslagare i 2D och 3D som kan bli sånger, berättelser och gåvor.",
      "home.people.lead": "En oberoende studio grundad i Sverige som förenar fullstackutveckling med kreativa AI-produktidéer.",
      "home.person.description": "AI-applikationsutvecklare och backend-/fullstackutvecklare i Stockholm med över sex års erfarenhet av verksamhetskritiska system i C#/.NET, ASP.NET och SQL Server i Norge och Sverige. Arbetar även med React/TypeScript, RabbitMQ/Docker och AI-agenter. Vinnare av två hackathonpriser 2026.",
      "home.person.cta": "Personlig sida och CV →",
      "home.hero.explore": "Utforska kommande projekt", "home.hero.meet": "Möt grundaren", "home.hero.resume": "Meriter (/joe)",
      "home.ventures.title": "Två kreativa plattformar under utveckling",
      "home.ventures.lead": "Projekten har samma mål: att göra det enklare att förvandla idéer till spelbar och delbar mjukvara, utan att tumma på ingenjörskvaliteten.",
      "home.about.title": "Varför ‘Forever Young’ och fy-élan?", "home.people.title": "Personen bakom Forever Young",
      "home.contact.title": "Kontakta Forever Young", "home.contact.lead": "Hör av dig om samarbeten, förhandsåtkomst till prototyper, evenemang eller ingenjörsroller.",
      "home.about.lead": "Élan betyder livskraft, anda och stil. Forever Young grundades utifrån övertygelsen att teknik är som bäst när den bevarar nyfikenheten, väcker skratt bland vänner och förvandlar kreativitet till minnen som består.",
      "home.playful.title": "Lekfullt från början", "home.playful.body": "Från klassiska sällskapsspel till uttrycksfulla digitala avatarer bygger vi mjukvara som människor använder för glädje, inte bara för måsten.",
      "home.engineering.title": "Fullstackutveckling", "home.engineering.body": "Lekfulla produkter behöver också en stabil grund: isolerad körning, tillförlitliga databaser, synkronisering i realtid och en välfungerande molndrift.",
      "home.share.title": "Skapat för att delas", "home.share.body": "Varje skapelse, från ett anpassat femminutersspel till ett animerat födelsedagsägg, ska kunna delas med en enda länk.",
      "home.roadmap.label": "KOMMANDE PROJEKT · FÄRDPLAN", "home.game.title": "PromptPlay — Anpassad AI-arena för sällskapsspel",
      "home.game.description": "Beskriv vad du vill spela och reglerna, från Gomoku, Go och Sudoku till arkadspel eller social deduktion. PromptPlay gör idén till ett anpassat spel.",
      "home.game.feature1": "Skapa anpassad spelmekanik, överraskningar och poängregler från en prompt.", "home.game.feature2": "Starta spelet med ett klick i en isolerad miljö.",
      "home.game.feature3": "Bjud in vänner med en direktlänk och spela eller gör om spel som andra har delat.",
      "home.gift.title": "AnimaGift — Levande karaktärer, sånger och berättelser",
      "home.gift.description": "Skapa och spara en digital karaktär – en person, ett husdjur, en idol, ett djur eller till och med ett ägg. Ge den liv med musik, berättelser och 2D- eller 3D-animation.",
      "home.gift.feature1": "Skapa en karaktär och spara den som ett digitalt minne att återanvända.", "home.gift.feature2": "Skapa sånger och korta berättelser utifrån karaktärens personlighet.",
      "home.gift.feature3": "Gör interaktiva animerade scener att uppleva eller dela som en gåva.",
      "home.idea1.status": "Idé 01 · Arkitektur", "home.idea2.status": "Idé 02 · Koncept",
      "home.lab": "LABBFÖRHANDSVISNING", "home.demo.game": "Sällskapsspel", "home.demo.board": "Brädspelsremix", "home.demo.gift": "Levande gåva",
      "home.demo.game.status": "Projekt 01 · PromptPlay", "home.demo.board.status": "Projekt 01 · Klassisk remix", "home.demo.gift.status": "Projekt 02 · AnimaGift",
      "home.demo.game.output": "<strong>Prompt:</strong> ”Skapa ett socialt spel för sex personer om en rymdkabin, med dolda roller, 90-sekundersrundor och poängtavla i realtid.”<br><br><strong>Resultat:</strong> Rummet <code>fyelan.com/r/k9x2</code> är klart → isolerad miljö med WebSocket-synkronisering i realtid.",
      "home.demo.board.output": "<strong>Prompt:</strong> ”Spela Gomoku på ett 15×15-bräde där en slumpmässig isruta läggs till var femte tur.”<br><br><strong>Resultat:</strong> Delbar spellänk skapad → synkroniserade turer för två spelare och repriser.",
      "home.demo.gift.output": "<strong>Avatar:</strong> Ett gyllene ägg med små hörlurar och halsduk.<br><br><strong>Gåva:</strong> En egen födelsedagssång och en dans i 3D, samlade i en delbar hälsning.",
      "resume.job.backend.title": "Backendutvecklare", "resume.job.backend.description": "Backendutveckling för en stor plattform för evenemangshantering byggd med C#, .NET, ASP.NET, Entity Framework och SQL Server.",
      "resume.job.backend.bullet1": "Utformade publika API-endpoints med åtkomstkontroll och behörigheter per kundmiljö.", "resume.job.backend.bullet2": "Byggde e-post- och SMS-flöden med RabbitMQ och Docker-baserade tjänster.",
      "resume.job.backend.bullet3": "Flyttade äldre funktioner till den aktuella tjänstearkitekturen och migrerade databasscheman med EF.", "resume.job.backend.bullet4": "Levererade rapporter, dokumentgenerering och integrationer med externa tjänster.",
      "resume.job.backend.bullet5": "Arbetade med kodgranskning, xUnit-tester och CI/CD med Git, Bitbucket och Jira.",
      "resume.job.system.title": "Systemutvecklare", "resume.job.system.description": "Fullstackutveckling för en produktplattform inom betalningar, logistik och analys.",
      "resume.job.system.bullet1": "Integrerade betalningsleverantörer och byggde flöden för återkommande betalningar.", "resume.job.system.bullet2": "Byggde funktioner för lager, logistik och business intelligence-rapporter.",
      "resume.job.fullstack.title": "Fullstackutvecklare", "resume.job.fullstack.description": "Konsultuppdrag inom fullstackutveckling i två projekt.",
      "resume.job.fullstack.bullet1": "Migrerade relationsdatamodeller till en dokumentdatabas.", "resume.job.fullstack.bullet2": "Byggde en React-app och bidrog till en frågesportsplattform med forum och meddelanden.",
      "resume.job.web.title": "Webbutvecklare", "resume.job.web.description": "Konsultuppdrag inom webbutveckling för olika kunder, från marknadswebbplatser till en konferensplattform online.",
      "privacy.section1.title": "1. Statisk informationswebbplats", "privacy.section1.body": "fyelan.com är en informations- och portföljwebbplats. Vi använder inte påträngande annonsspårare och säljer inte personuppgifter. Endast vanliga lokala webbläsarinställningar, som tema och språkval, sparas på din enhet.",
      "privacy.section2.title": "2. E-postkommunikation", "privacy.section2.body": "Meddelanden till våra angivna e-postadresser används endast för att besvara din fråga.",
      "privacy.section3.title": "3. Kommande produkter", "privacy.section3.body": "Produktspecifika villkor för användarprompter, spelrum och sparade digitala karaktärer publiceras före lansering.",
      "privacy.section4.title": "4. Kontakt", "privacy.section4.body": "Frågor om integritet eller juridisk information kan skickas till info@fyelan.com.",
      "privacy.title": "Integritet och juridik — Forever Young (fyelan.com)", "privacy.heading": "Integritetspolicy och villkor",
      "resume.title": "Dongping Joe Sun — AI-applikationsutvecklare | Forever Young", "resume.summary": "SAMMANFATTNING",
      "resume.summary.body": "AI-applikationsutvecklare och backendutvecklare med över sex års erfarenhet av C#/.NET, ASP.NET och SQL Server samt modernisering av verksamhetskritiska system i Norge och Sverige. Erfarenhet av React, TypeScript, Angular, tjänsteintegration, meddelandeflöden, Docker och AI-assisterad utveckling. Första plats i Safe & Healthy Workplace Hackathon 2026 och andra plats vid Databricks World Tour Stockholm.",
      "resume.award.databricks.title": "Andra plats och demopresentation — Databricks World Tour Stockholm", "resume.award.databricks.body": "Kom på andra plats och bjöds in att visa en digital tvillingprototyp för byggbranschen vid Databricks World Tour Stockholm. Den kombinerar platsbilder och projektdata för att jämföra planering med faktiskt förlopp och stödja inspektioner.",
      "resume.award.databricks.bullet1": "Byggde ett AI-stött inspektionsflöde som omvandlar ritningar och projektkrav till strukturerade checklistor.", "resume.award.databricks.bullet2": "Föreslog inspektionsmetoder och utrustning och vägledde ingenjörer i vad som skulle kontrolleras och dokumenteras på plats.",
      "resume.award.safety.title": "Första plats — Safe & Healthy Workplace Hackathon 2026", "resume.award.safety.body": "Ingick i det vinnande laget som byggde en AI-prototyp för arbetsmiljö med multimodala indata, strukturerad riskbedömning och sökbaserad vägledning. Deltog även i flera 2Hero AI-hackathon under 2026.",
      "resume.older.title": "Programvaruutveckling, Business Intelligence och kommersiella roller", "resume.older.body": "Databasutveckling, underhåll av .NET-backend och nordisk reseplanering på Goat Travel i Stockholm. Tidigare divisionschef på Zheshang Insurance i Hangzhou med ansvar för aktuariell modellering, verksamhetsstyrning, finansiell rapportering och skadeanalys. Började inom e-handelssupport och internationell reseverksamhet.",
      "resume.achievements": "Utmärkelser", "resume.experience": "Yrkeserfarenhet", "resume.education": "Utbildning"
    },
    no: {
      "nav.about": "Om oss", "nav.people": "Personer", "nav.contact": "Kontakt", "nav.ventures": "Prosjekter",
      "nav.resume": "Joe Sun →", "nav.home": "Hjem", "nav.account": "Konto",
      "nav.achievements": "Utmerkelser", "nav.experience": "Erfaring", "nav.skills": "Ferdigheter", "nav.education": "Utdanning",
      "language.label": "Språk", "theme.dark": "Bytt til mørk modus", "theme.light": "Bytt til lys modus",
      "home.title": "Forever Young (fyelan.com) — Lekne AI-spill og levende digitale gaver",
      "home.description": "Forever Young (fyelan.com) er et uavhengig programvarestudio som lager AI-genererte flerspiller-selskapsspill og interaktive digitale 2D- og 3D-karakterer.",
      "home.hero.title": "Programvare med <span class=\"hero-highlight\">élan</span> — spill, karakterer og delt glede.",
      "home.hero.description": "Forever Young er et uavhengig programvarestudio som lager lekne AI-opplevelser: tilpassede flerspiller-selskapsspill og levende digitale følgesvenner i 2D og 3D som kan bli til sanger, historier og gaver.",
      "home.people.lead": "Et uavhengig studio grunnlagt i Sverige som kombinerer fullstackutvikling med kreative AI-produkteksperimenter.",
      "home.person.description": "AI-applikasjonsutvikler og backend-/fullstackutvikler i Stockholm med over seks års erfaring med forretningskritiske systemer i C#/.NET, ASP.NET og SQL Server i Norge og Sverige. Jobber også med React/TypeScript, RabbitMQ/Docker og AI-agenter. Vinner av to hackathonpriser i 2026.",
      "home.person.cta": "Personlig side og CV →",
      "home.hero.explore": "Utforsk kommende prosjekter", "home.hero.meet": "Møt grunnleggeren", "home.hero.resume": "CV (/joe)",
      "home.ventures.title": "To kreative plattformer under utvikling",
      "home.ventures.lead": "Prosjektene har samme mål: å gjøre det enklere å gjøre ideer om til spillbar og delbar programvare, uten å gå på kompromiss med ingeniørkvaliteten.",
      "home.about.title": "Hvorfor ‘Forever Young’ og fy-élan?", "home.people.title": "Personen bak Forever Young",
      "home.contact.title": "Ta kontakt med Forever Young", "home.contact.lead": "Ta kontakt om samarbeid, tidlig tilgang til prototyper, arrangementer eller ingeniørstillinger.",
      "home.about.lead": "Élan betyr livskraft, ånd og stil. Forever Young ble grunnlagt med troen på at teknologi er best når den bevarer nysgjerrigheten, skaper latter blant venner og gjør kreativitet til varige minner.",
      "home.playful.title": "Lekent fra starten", "home.playful.body": "Fra klassiske selskapsspill til uttrykksfulle digitale avatarer lager vi programvare som folk bruker for glede, ikke bare for plikter.",
      "home.engineering.title": "Fullstackutvikling", "home.engineering.body": "Lekne produkter trenger også et solid fundament: isolert kjøring, pålitelige databaser, synkronisering i sanntid og ryddig skydrift.",
      "home.share.title": "Laget for å deles", "home.share.body": "Hver skapelse, fra et tilpasset femminutters spillrom til et animert bursdags-egg, skal kunne deles med én lenke.",
      "home.roadmap.label": "KOMMENDE PROSJEKTER · VEIKART", "home.game.title": "PromptPlay — Tilpasset AI-arena for selskapsspill",
      "home.game.description": "Beskriv hva du vil spille og reglene, fra Gomoku, Go og Sudoku til arkadespill eller sosial deduksjon. PromptPlay gjør ideen om til et tilpasset spill.",
      "home.game.feature1": "Lag egne spillmekanikker, overraskelser og poengregler fra en prompt.", "home.game.feature2": "Start spillet med ett klikk i et isolert miljø.",
      "home.game.feature3": "Inviter venner med en romlenke, og spill eller gjør om spill som andre har delt.",
      "home.gift.title": "AnimaGift — Levende karakterer, sanger og historier",
      "home.gift.description": "Lag og lagre en digital karakter – en person, et kjæledyr, et idol, et dyr eller til og med et egg. Gi den liv med musikk, historier og 2D- eller 3D-animasjon.",
      "home.gift.feature1": "Bygg en karakter og lagre den som et digitalt minne du kan bruke igjen.", "home.gift.feature2": "Lag sanger og korte historier som passer til karakteren.",
      "home.gift.feature3": "Lag interaktive animerte scener som du kan oppleve eller dele som en gave.",
      "home.idea1.status": "Idé 01 · Arkitektur", "home.idea2.status": "Idé 02 · Konsept",
      "home.lab": "LABFORHÅNDSVISNING", "home.demo.game": "Selskapsspill", "home.demo.board": "Brettspill-remiks", "home.demo.gift": "Levende gave",
      "home.demo.game.status": "Prosjekt 01 · PromptPlay", "home.demo.board.status": "Prosjekt 01 · Klassisk remiks", "home.demo.gift.status": "Prosjekt 02 · AnimaGift",
      "home.demo.game.output": "<strong>Prompt:</strong> «Lag et sosialt spill for seks personer om en romkabin, med skjulte roller, runder på 90 sekunder og poengtavle i sanntid.»<br><br><strong>Resultat:</strong> Rommet <code>fyelan.com/r/k9x2</code> er klart → isolert miljø med WebSocket-synkronisering i sanntid.",
      "home.demo.board.output": "<strong>Prompt:</strong> «Spill Gomoku på et 15×15-brett der en tilfeldig isbrikke legges ut hver femte tur.»<br><br><strong>Resultat:</strong> Delbar spill-lenke opprettet → synkroniserte turer for to spillere og kamprepriser.",
      "home.demo.gift.output": "<strong>Avatar:</strong> Et gyllent egg med små hodetelefoner og skjerf.<br><br><strong>Gave:</strong> En egen bursdagssang og 3D-dans samlet i en delbar hilsen.",
      "resume.job.backend.title": "Backendutvikler", "resume.job.backend.description": "Backendutvikling for en stor plattform for arrangementshåndtering bygget med C#, .NET, ASP.NET, Entity Framework og SQL Server.",
      "resume.job.backend.bullet1": "Utformet offentlige API-endepunkter med tilgangskontroll og tilgang per kundemiljø.", "resume.job.backend.bullet2": "Bygget e-post- og SMS-flyter med RabbitMQ og Docker-baserte tjenester.",
      "resume.job.backend.bullet3": "Flyttet eldre funksjoner til den nåværende tjenestearkitekturen og migrerte databaseskjemaer med EF.", "resume.job.backend.bullet4": "Lever­te rapporter, dokumentgenerering og integrasjoner med tredjepartstjenester.",
      "resume.job.backend.bullet5": "Jobbet med kodegjennomgang, xUnit-tester og CI/CD med Git, Bitbucket og Jira.",
      "resume.job.system.title": "Systemutvikler", "resume.job.system.description": "Fullstackutvikling for en produktplattform innen betaling, logistikk og analyse.",
      "resume.job.system.bullet1": "Integrerte betalingsleverandører og bygget flyter for gjentakende betalinger.", "resume.job.system.bullet2": "Bygget funksjoner for lager, logistikk og rapportering med business intelligence.",
      "resume.job.fullstack.title": "Fullstackutvikler", "resume.job.fullstack.description": "Konsulentarbeid med fullstackutvikling i to prosjekter.",
      "resume.job.fullstack.bullet1": "Migrerte relasjonsdatamodeller til en dokumentdatabase.", "resume.job.fullstack.bullet2": "Bygget en React-app og bidro til en quizplattform med forum og meldinger.",
      "resume.job.web.title": "Webutvikler", "resume.job.web.description": "Konsulentarbeid med webutvikling for ulike kunder, fra markedsnettsteder til en konferanseplattform på nett.",
      "privacy.section1.title": "1. Statisk informasjonsside", "privacy.section1.body": "fyelan.com er en informasjons- og porteføljeside. Vi bruker ikke påtrengende annonsesporing og selger ikke personopplysninger. Bare vanlige lokale nettleserinnstillinger, som tema og språkvalg, lagres på enheten din.",
      "privacy.section2.title": "2. E-postkommunikasjon", "privacy.section2.body": "Meldinger til våre oppgitte e-postadresser brukes bare til å svare på henvendelsen din.",
      "privacy.section3.title": "3. Kommende produkter", "privacy.section3.body": "Produktvilkår for brukerprompter, spillrom og lagrede digitale karakterer publiseres før offentlig lansering.",
      "privacy.section4.title": "4. Kontakt", "privacy.section4.body": "Spørsmål om personvern eller juridisk informasjon kan sendes til info@fyelan.com.",
      "privacy.title": "Personvern og juridisk — Forever Young (fyelan.com)", "privacy.heading": "Personvernerklæring og vilkår",
      "resume.title": "Dongping Joe Sun — AI-applikasjonsutvikler | Forever Young", "resume.summary": "SAMMENDRAG",
      "resume.summary.body": "AI-applikasjonsutvikler og backendutvikler med over seks års erfaring med C#/.NET, ASP.NET og SQL Server, og modernisering av forretningskritiske systemer i Norge og Sverige. Erfaring med React, TypeScript, Angular, tjenesteintegrasjon, meldingsflyt, Docker og AI-assistert utvikling. Førsteplass i Safe & Healthy Workplace Hackathon 2026 og andreplass under Databricks World Tour Stockholm.",
      "resume.award.databricks.title": "Andreplass og demonstrasjon — Databricks World Tour Stockholm", "resume.award.databricks.body": "Tok andreplass og ble invitert til å vise en digital tvillingprototype for bygg på Databricks World Tour Stockholm. Den kombinerer bilder fra byggeplassen og prosjektdata for å sammenligne planlagt og faktisk fremdrift og støtte inspeksjoner.",
      "resume.award.databricks.bullet1": "Bygget en AI-støttet inspeksjonsflyt som gjør tegninger og prosjektkrav om til strukturerte sjekklister.", "resume.award.databricks.bullet2": "Foreslo inspeksjonsmetoder og utstyr og veiledet ingeniører i hva som skulle kontrolleres og dokumenteres på stedet.",
      "resume.award.safety.title": "Førsteplass — Safe & Healthy Workplace Hackathon 2026", "resume.award.safety.body": "Var med på vinnerlaget som bygget en AI-prototype for arbeidsmiljø med multimodale data, strukturert risikovurdering og søkebasert veiledning. Deltok også i flere 2Hero AI-hackatoner i 2026.",
      "resume.older.title": "Programvareutvikling, Business Intelligence og kommersielle roller", "resume.older.body": "Databaseutvikling, vedlikehold av .NET-backend og nordisk reiseplanlegging hos Goat Travel i Stockholm. Tidligere divisjonsleder i Zheshang Insurance i Hangzhou, med ansvar for aktuarmodellering, virksomhetsstyring, finansiell rapportering og skadeanalyse. Startet med kundeservice innen netthandel og internasjonal reisedrift.",
      "resume.achievements": "Utmerkelser", "resume.experience": "Arbeidserfaring", "resume.education": "Utdanning"
    },
    "zh-CN": {
      "nav.about": "关于我们", "nav.people": "团队", "nav.contact": "联系", "nav.ventures": "项目",
      "nav.resume": "Joe Sun →", "nav.home": "首页", "nav.account": "账户",
      "nav.achievements": "成就", "nav.experience": "工作经历", "nav.skills": "技能", "nav.education": "教育背景",
      "language.label": "语言", "theme.dark": "切换到深色模式", "theme.light": "切换到浅色模式",
      "home.title": "Forever Young (fyelan.com) — 充满乐趣的 AI 游戏与鲜活数字礼物",
      "home.description": "Forever Young (fyelan.com) 是一家独立软件工作室，专注于 AI 多人派对游戏和互动式 2D/3D 数字角色礼物。",
      "home.hero.title": "以<span class=\"hero-highlight\">热情</span>创造软件——游戏、角色与共享的快乐。",
      "home.hero.description": "Forever Young 是一家独立软件工作室，打造有趣的 AI 原生体验：即刻定制的多人派对游戏，以及可化作歌曲、故事和礼物的鲜活 2D/3D 数字伙伴。",
      "home.people.lead": "一家创立于瑞典的独立工作室，将全栈工程能力与创意 AI 产品实验相结合。",
      "home.person.description": "常驻斯德哥尔摩的 AI 应用开发与后端/全栈工程师，拥有 6 年以上 C#/.NET、ASP.NET 和 SQL Server 关键业务系统开发经验，工作经历涵盖挪威和瑞典。也使用 React/TypeScript、RabbitMQ/Docker 并开发 AI Agent。2026 年获得两项黑客松奖项。",
      "home.person.cta": "个人主页与简历 →",
      "home.hero.explore": "探索即将推出的项目", "home.hero.meet": "认识创始人", "home.hero.resume": "个人简历 (/joe)",
      "home.ventures.title": "正在打造的两个创意平台",
      "home.ventures.lead": "两个项目有着共同目标：降低从创意到可玩、可分享软件的门槛，同时坚持严谨的工程实践。",
      "home.about.title": "为什么叫“Forever Young”和 fy-élan？", "home.people.title": "Forever Young 的创造者",
      "home.contact.title": "联系 Forever Young", "home.contact.lead": "欢迎联系洽谈合作、申请原型产品体验、活动咨询或工程岗位机会。",
      "home.about.lead": "Élan 意为活力、精神与风采。Forever Young 相信，优秀的技术应当保留好奇心、带来朋友间的欢笑，并将创意转化为长久的回忆。",
      "home.playful.title": "乐趣融入设计", "home.playful.body": "从经典桌游和派对游戏到富有表现力的数字形象，我们打造让人因快乐而打开的软件，而不只是处理事务的工具。",
      "home.engineering.title": "全栈工程能力", "home.engineering.body": "有趣的产品也需要可靠的基础设施：隔离执行环境、稳定的数据库、实时状态同步和清晰的云端部署。",
      "home.share.title": "为分享而创造", "home.share.body": "每项创作，无论是定制的五分钟游戏房间，还是会动的生日彩蛋，都可以通过一个链接分享。",
      "home.roadmap.label": "即将推出的项目 · 路线图", "home.game.title": "PromptPlay — 定制 AI 派对游戏平台",
      "home.game.description": "描述你想玩的游戏和规则，从五子棋、围棋、数独，到街机游戏或社交推理。PromptPlay 会把想法变成专属游戏。",
      "home.game.feature1": "根据提示即时生成专属玩法、变化规则和计分方式。", "home.game.feature2": "一键在隔离环境中启动游戏。",
      "home.game.feature3": "生成房间链接邀请朋友，一起游玩或改编他人分享的游戏。",
      "home.gift.title": "AnimaGift — 鲜活角色、歌曲与故事",
      "home.gift.description": "创建并保存一个数字角色——可以是自己、宠物、偶像、动物，甚至是一颗蛋。用音乐、故事和 2D/3D 动画赋予它生命。",
      "home.gift.feature1": "创建角色并保存为可重复使用的数字纪念品。", "home.gift.feature2": "根据角色个性创作歌曲和短篇故事。",
      "home.gift.feature3": "制作互动动画场景，自己欣赏或作为礼物分享。",
      "home.idea1.status": "构想 01 · 架构设计中", "home.idea2.status": "构想 02 · 概念阶段",
      "home.lab": "实验室预览", "home.demo.game": "派对游戏", "home.demo.board": "棋盘改编", "home.demo.gift": "鲜活礼物",
      "home.demo.game.status": "项目 01 · PromptPlay", "home.demo.board.status": "项目 01 · 经典改编", "home.demo.gift.status": "项目 02 · AnimaGift",
      "home.demo.game.output": "<strong>提示词：</strong>“创建一个 6 人太空舱派对游戏，包含隐藏身份、每轮 90 秒和实时计分板。”<br><br><strong>结果：</strong>房间 <code>fyelan.com/r/k9x2</code> 已就绪 → 使用隔离运行环境和实时 WebSocket 同步。",
      "home.demo.board.output": "<strong>提示词：</strong>“在 15×15 棋盘上玩五子棋，每五回合随机放置一块冰霜格。”<br><br><strong>结果：</strong>已生成可分享的游戏链接 → 支持双人回合同步和对局回放。",
      "home.demo.gift.output": "<strong>角色：</strong>戴着迷你耳机、围着围巾的金色小蛋。<br><br><strong>礼物：</strong>原创生日歌与 3D 舞蹈动画，打包成一份可分享的祝福。",
      "resume.job.backend.title": "后端开发工程师", "resume.job.backend.description": "负责大型活动管理平台的后端开发，技术包括 C#、.NET、ASP.NET、Entity Framework 和 SQL Server。",
      "resume.job.backend.bullet1": "设计并交付公共 API 接口，包括访问控制和租户级授权。", "resume.job.backend.bullet2": "使用 RabbitMQ 和 Docker 容器化服务实现邮件与短信流程。",
      "resume.job.backend.bullet3": "将旧功能迁移到当前服务架构，并使用 EF 完成数据库结构迁移。", "resume.job.backend.bullet4": "开发报表、文档生成和第三方服务集成。",
      "resume.job.backend.bullet5": "参与代码审查、xUnit 自动化测试，以及基于 Git、Bitbucket 和 Jira 的 CI/CD 工作。",
      "resume.job.system.title": "系统开发工程师", "resume.job.system.description": "为涵盖支付、物流和数据分析的产品平台提供全栈开发。",
      "resume.job.system.bullet1": "集成多家支付服务商，并构建周期性付款流程。", "resume.job.system.bullet2": "开发库存、物流功能和业务分析报表。",
      "resume.job.fullstack.title": "全栈开发工程师", "resume.job.fullstack.description": "参与两个项目的合同制全栈开发工作。",
      "resume.job.fullstack.bullet1": "将关系型数据模型迁移到文档数据库。", "resume.job.fullstack.bullet2": "开发 React 单页应用，并参与社区问答平台的论坛和消息功能建设。",
      "resume.job.web.title": "网站开发工程师", "resume.job.web.description": "为不同客户提供合同制网站开发，从营销网站到线上会议平台。",
      "privacy.section1.title": "1. 静态信息网站", "privacy.section1.body": "fyelan.com 是工作室介绍和作品集网站。我们不使用侵入式广告跟踪器，也不出售个人数据。只有主题和语言等常规浏览器偏好会保存在你的设备上。",
      "privacy.section2.title": "2. 电子邮件沟通", "privacy.section2.body": "发送到网站所列邮箱的信息仅用于回复你的咨询。",
      "privacy.section3.title": "3. 即将推出的产品", "privacy.section3.body": "有关用户提示词、游戏房间和已保存数字角色的产品条款将在正式发布前公布。",
      "privacy.section4.title": "4. 联系方式", "privacy.section4.body": "如有隐私或法律信息方面的问题，请发送邮件至 info@fyelan.com。",
      "privacy.title": "隐私与法律信息 — Forever Young (fyelan.com)", "privacy.heading": "隐私政策与条款",
      "resume.title": "Dongping Joe Sun — AI 应用开发工程师 | Forever Young", "resume.summary": "个人简介",
      "resume.summary.body": "AI 应用开发与后端工程师，拥有 6 年以上 C#/.NET、ASP.NET 和 SQL Server 经验，曾为挪威和瑞典的关键业务系统进行现代化改造。熟悉 React、TypeScript、Angular、服务集成、消息队列、Docker 和 AI 辅助开发。获得 2026 Safe & Healthy Workplace Hackathon 一等奖，并在 Databricks World Tour Stockholm 获得二等奖。",
      "resume.award.databricks.title": "二等奖及项目展示 — Databricks World Tour Stockholm", "resume.award.databricks.body": "在黑客松中获得二等奖，并受邀在 Databricks World Tour Stockholm 展示建筑数字孪生原型。该原型结合现场图像与项目数据，对比计划和实际进度，辅助现场检查。",
      "resume.award.databricks.bullet1": "构建 AI 辅助检查流程，将图纸和项目要求转化为结构化检查清单。", "resume.award.databricks.bullet2": "推荐检查方法和设备，并指导工程师在现场需要检查和记录的内容。",
      "resume.award.safety.title": "一等奖 — 2026 Safe & Healthy Workplace Hackathon", "resume.award.safety.body": "作为获胜团队成员，参与开发 AI 职场安全原型，结合多模态输入、结构化风险评估和检索式指导。2026 年还参加了多场 2Hero AI 黑客松。",
      "resume.older.title": "软件开发、商业智能与商务相关工作", "resume.older.body": "曾从事数据库开发、.NET 后端维护，并在斯德哥尔摩 Goat Travel 负责北欧旅游规划。此前在杭州浙商保险担任部门管理职务，涉及精算建模、业务管理、财务报告和理赔分析。早期从事电商客户服务和国际旅游运营。",
      "resume.achievements": "成就", "resume.experience": "工作经历", "resume.education": "教育背景"
    }
  };

  function languageFromLocale(locale) {
    const value = String(locale || "").toLowerCase();
    if (value.startsWith("sv")) return "sv";
    if (value.startsWith("no") || value.startsWith("nb") || value.startsWith("nn")) return "no";
    if (value.startsWith("zh")) return "zh-CN";
    if (value.startsWith("en")) return "en";
    return null;
  }

  function resolveLanguage(savedLanguage, browserLanguages) {
    if (supported.includes(savedLanguage)) return savedLanguage;
    for (const locale of browserLanguages || []) {
      const match = languageFromLocale(locale);
      if (match) return match;
    }
    return "en";
  }

  function translate(language, key) {
    const locale = supported.includes(language) ? language : "en";
    return messages[locale][key] || messages.en[key] || key;
  }

  function applyLanguage(language, documentObject) {
    const doc = documentObject || document;
    const locale = supported.includes(language) ? language : "en";
    doc.documentElement.lang = locale;
    doc.querySelectorAll("[data-i18n]").forEach((element) => {
      if (element.hasAttribute && element.hasAttribute("data-i18n-html")) element.innerHTML = translate(locale, element.dataset.i18n);
      else element.textContent = translate(locale, element.dataset.i18n);
    });
    doc.querySelectorAll("[data-i18n-attr]").forEach((element) => {
      const [attribute, key] = element.dataset.i18nAttr.split(":");
      element.setAttribute(attribute, translate(locale, key));
    });
    const title = doc.querySelector('meta[name="fyelan-title"]');
    if (title) doc.title = translate(locale, title.content);
    const description = doc.querySelector('meta[name="fyelan-description"]');
    const descriptionKey = description && description.content;
    const descriptionMeta = doc.querySelector('meta[name="description"]');
    if (descriptionKey && descriptionMeta) descriptionMeta.content = translate(locale, descriptionKey);
    doc.querySelectorAll("[data-language]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.language === locale));
    });
  }

  return { supported, messages, languageFromLocale, resolveLanguage, translate, applyLanguage };
});

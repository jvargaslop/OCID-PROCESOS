/* ============================================================
   PLANTILLAS DE DOCUMENTOS
   Arma en el navegador un .docx con el formato de la Oficina. Nada sale del equipo.
   Marcas del texto:  **negrita**   [[DATO QUE FALTA]] (amarillo, entre corchetes)   {{revisar}} (amarillo)
   Inicio de párrafo: "# " título centrado   "> " cita   "- " viñeta   "^ " centrado sin negrita
   No escribir aquí nombres ni datos de procesos: el repositorio es público.
   ============================================================ */
window.Plantillas = (()=>{
"use strict";
const MESES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const NUM = "primero dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve treinta treinta y uno".split(/ (?!y |uno$)/);
const ORD = ["PRIMERO","SEGUNDO","TERCERO","CUARTO","QUINTO","SEXTO","SÉPTIMO","OCTAVO","NOVENO","DÉCIMO"];
const partes = f => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(f||""); return m ? [+m[1],+m[2],+m[3]] : null; };
const fechaCorta = f => { const p = partes(f); return p ? `${p[2]} de ${MESES[p[1]-1]} de ${p[0]}` : ""; };
const fechaLarga = f => { const p = partes(f); return p ? `${NUM[p[2]-1]} (${p[2]}) de ${MESES[p[1]-1]} de ${p[0]}` : ""; };
// Lo que escribe la persona no puede activar las marcas del texto.
const limpio = s => String(s==null?"":s).replace(/\*{2,}/g,"*").replace(/\[{2,}/g,"[").replace(/\]{2,}/g,"]").replace(/\{{2,}/g,"{").replace(/\}{2,}/g,"}").trim();
const SIN_IDENTIFICAR = /averigua|identifica|individualiza|indetermina|desconocid|por establecer|sin investigado/i;

/* ---- Personas: concordancia sin adivinar el género ---- */
const TRAT = { m:{el:"el señor",de:"del señor",a:"al señor",o:"o"}, f:{el:"la señora",de:"de la señora",a:"a la señora",o:"a"}, x:{el:"el(la) señor(a)",de:"del(la) señor(a)",a:"al(la) señor(a)",o:"o(a)"} };
const PLUR = { m:{el:"los señores",de:"de los señores",a:"a los señores",o:"os"}, f:{el:"las señoras",de:"de las señoras",a:"a las señoras",o:"as"}, x:{el:"los(as) señores(as)",de:"de los(as) señores(as)",a:"a los(as) señores(as)",o:"os(as)"} };
function grupo(lista, hueco){
  const l = lista.length ? lista : [{ trat:"x", nombre:"" }];
  const g = l.some(p=>p.trat==="x"||!p.trat) ? "x" : l.every(p=>p.trat==="f") ? "f" : "m";
  const T = (l.length>1 ? PLUR : TRAT)[g];
  const nom = p => p.nombre ? `**${limpio(p.nombre).toUpperCase()}**` : `[[${hueco}]]`;
  const conDatos = p => `${nom(p)}, identificad${TRAT[p.trat||"x"].o} con C.C. No. ${limpio(p.documento)||"[[NÚMERO DE CÉDULA]]"}, en el cargo de ${limpio(p.cargo)||"[[CARGO, CÓDIGO Y GRADO]]"}`;
  const une = (a, y) => a.length>1 ? a.slice(0,-1).join(y===";"?"; ":", ")+(y===";"?"; y ":" y ")+a[a.length-1] : a[0];
  return { o:T.o, varios:l.length>1,
    nombre:une(l.map(nom)), con:prep=>`${T[prep]} ${une(l.map(nom))}`, datos:prep=>`${T[prep]} ${une(l.map(conDatos),";")}` };
}

/* ---- Campos que se repiten ---- */
const HECHOS = { k:"hechos", l:"Hechos", t:"area", h:"HECHOS: qué ocurrió, cuándo, dónde y cómo se conoció", v:p=>p.resumen };
const FHECHOS = { k:"fechaHechos", l:"Fecha de los hechos", h:"FECHA DE LOS HECHOS", ph:"Ej: vigencia 2026" };
const PRUEBAS = { k:"pruebas", l:"Pruebas que se ordenan (una por línea)", t:"lista", h:"PRUEBA QUE SE ORDENA, a quién se solicita y qué debe remitir" };
const SOLIC = [
  { k:"fSolicitud", l:"Fecha de la solicitud", t:"date", h:"FECHA DE LA SOLICITUD" },
  { k:"medio", l:"Cómo llegó", t:"sel", o:["correo electrónico","oficio","escrito radicado"] } ];
const F_INDAG = { k:"fIndagacion", l:"Fecha del auto de indagación previa", t:"date", h:"FECHA DEL AUTO DE INDAGACIÓN PREVIA", v:p=>p.fechaIndagacion };
const F_APERT = { k:"fApertura", l:"Fecha del auto de apertura de investigación", t:"date", h:"FECHA DEL AUTO DE APERTURA", v:p=>p.fechaInvestigacion };

/* ---- Textos que se repiten ---- */
const ENTIDAD = "Instituto Departamental de Salud de Nariño", OFICINA = "Oficina de Control Interno Disciplinario";
const Q147 = "Uno de los principios orientadores del sistema probatorio disciplinario lo constituye la necesidad y carga de la prueba. En virtud del artículo 147 del C.G.D., toda decisión interlocutoria y el fallo disciplinario “deben fundarse en pruebas legalmente producidas y aportadas al proceso por petición de cualquier sujeto procesal o en forma oficiosa”, añadiendo además que “La carga de la prueba corresponde al Estado”.";
const Q148 = "Esto se complementa con el deber de la autoridad competente de mantenerse imparcial en la búsqueda de la prueba, pues según el artículo 148 de la Ley 1952 de 2019 debe buscar “la verdad real”, lo que implica “investigar con igual rigor los hechos y circunstancias que demuestren la existencia de la falta disciplinaria y la responsabilidad del investigado, y los que tiendan a demostrar su inexistencia o lo eximan de responsabilidad. Para tal efecto, el funcionario podrá decretar pruebas de oficio”.";
const COM129 = "Comuníquese la presente decisión conforme lo dispone el artículo 129 de la Ley 1952 de 2019, modificado por el artículo 24 de la Ley 2094 de 2021.";
const Q224 = "> “ARTÍCULO 224. ARCHIVO DEFINITIVO. En los casos de terminación del proceso disciplinario previstos en el artículo 90 y en el evento consagrado en el artículo 213 de este código, procederá el archivo definitivo de la investigación. Tal decisión hará tránsito a cosa juzgada. Cuando no haya sido posible identificar e individualizar al presunto autor, el archivo hará tránsito a cosa juzgada formal.”";
const COPIAS116 = "Conformar el cuaderno de copias atendiendo el mandato del artículo 116 del Código General Disciplinario.";
const CUM = "CÚMPLASE", COM = "COMUNÍQUESE Y CÚMPLASE", NOT = "NOTIFÍQUESE Y CÚMPLASE";
const V = "22-09-2023";
const comunicarQuejoso = c => c.quejosoAnonimo ? "Sin lugar a la comunicación de que trata el artículo 129 del C.G.D., por tratarse de una queja anónima."
  : c.esInforme ? "Sin lugar a la comunicación al quejoso de que trata el artículo 129 del C.G.D., en tanto la actuación se inició por informe de servidor público."
  : `Comunicar la presente decisión ${c.quejoso.con("a")}, conforme al artículo 129 del C.G.D., modificado por el artículo 24 de la Ley 2094 de 2021.`;

/* ============================================================
   LOS TIPOS. fmt = [título del encabezado, código, versión, fecha]
   ============================================================ */
const TIPOS = {
  indagacion:{ g:"Indagación previa", n:"Auto de indagación previa", fmt:["AUTO DE INDAGACIÓN PREVIA","F-PGTHSG16-01","02",V], cierre:CUM, indeterminado:true, com:true,
    campos:[HECHOS, FHECHOS, PRUEBAS],
    asunto:"Auto que ordena una Indagación Previa (artículo 208 de la Ley 1952 de 2019, modificado por el artículo 34 de la Ley 2094 de 2021)",
    cuerpo:c=>["# HECHOS", ...c.texto("hechos"), "# CONSIDERACIONES",
      "Al tenor de lo dispuesto en el artículo 208 de la Ley 1952 de 2019, modificado por el artículo 34 de la Ley 2094 de 2021, en caso de duda sobre la identificación o individualización del posible autor de la falta disciplinaria se adelantará indagación previa.",
      "La individualización del posible autor conlleva establecer que se trata de una persona en concreto y no otra, y adicionalmente agregar a esa individualización la identificación, que comprende el nombre, número de documento de identificación, cargo y nomenclatura.",
      "[[POR QUÉ NO ESTÁ IDENTIFICADO O INDIVIDUALIZADO EL POSIBLE AUTOR en este caso]]",
      "Esta exigencia es indispensable para iniciar investigación según lo previsto en el artículo 211 del Código General Disciplinario, razón por la cual el despacho procede a iniciar la presente actuación con las finalidades previstas en el artículo 208 del mismo código.",
      "{{En coherencia con lo anterior, este despacho considera pertinente tener en cuenta que la Procuraduría General de la Nación - Procuraduría Auxiliar para Asuntos Disciplinarios, mediante concepto No. 34 del 3 de junio de 2025, manifestó lo siguiente en torno a la procedencia del decreto de pruebas en etapa de indagación previa:}}",
      "> {{“(…) si bien el fin de la etapa de indagación previa responde a la necesidad de identificar o individualizar al presunto autor de la falta, ello no implica que la actividad probatoria deba circunscribirse a dicho aspecto, toda vez que, en virtud de los fines del proceso disciplinario y del principio de investigación integral, puede extenderse a demostrar la existencia del hecho y si constituye falta, y la responsabilidad del disciplinado o si actuó al amparo de una causal de exclusión; pruebas que podrán ser controvertidas tan pronto como el presunto autor adquiera la calidad de disciplinado”.}}",
      c.merito("por ser competencia de este despacho"), "# RESUELVE",
      ...c.ordena([
        "Proferir auto de Indagación Previa en los términos del artículo 208 de la Ley 1952 de 2019, modificado por el artículo 34 de la Ley 2094 de 2021, para identificar el posible autor o autores de la falta, en razón a su competencia.",
        ["Practíquese toda prueba y diligencia para identificar e individualizar el posible autor de la falta disciplinaria, en especial las siguientes:", ...c.lista("pruebas"), "- Practicar las demás pruebas conducentes y pertinentes que surjan directamente de las ordenadas para el consecuente perfeccionamiento de la indagación previa."],
        COPIAS116,
        `Comisionar a ${c.comisionado}, para que practique las pruebas ordenadas y las demás que surjan de las anteriores si fueren pertinentes, conducentes y tiendan a esclarecer la finalidad de la presente indagación.` ])] },

  inhibitorio:{ g:"Indagación previa", n:"Auto inhibitorio", fmt:["AUTO INHIBITORIO","F-PGTHSG16-19","03",V], cierre:CUM, sinInv:true,
    campos:[{...HECHOS,l:"Antecedentes",h:"ANTECEDENTES: quién informó, cuándo y qué hechos"}, {k:"causal",l:"Causal (artículo 209)",t:"sel",elegir:1,h:"CAUSAL DEL ARTÍCULO 209",o:["los hechos son disciplinariamente irrelevantes","los hechos son de imposible ocurrencia","la información o queja es manifiestamente temeraria","los hechos se presentaron de manera absolutamente inconcreta o difusa","la acción no puede iniciarse"]}, {k:"razones",l:"Por qué se configura",t:"area",h:"ANÁLISIS DEL CASO: por qué se configura la causal"}],
    cuerpo:c=>["# I. OBJETO DEL PRONUNCIAMIENTO",
      `De conformidad con la competencia asignada por el artículo 93 de la Ley 1952 de 2019, modificado por el artículo 14 de la Ley 2094 de 2021, y el artículo 209 ibidem, ${c.jefe} procede a decidir lo que en derecho corresponda dentro del presente asunto, en atención a los siguientes,`,
      "# II. ANTECEDENTES", ...c.texto("hechos"), "# III. CONSIDERACIONES DEL DESPACHO",
      "La facultad sancionadora del Estado en materia disciplinaria se encamina a la preservación y restauración del ordenamiento jurídico cuando es vulnerado por los servidores públicos y particulares disciplinables que incumplen sus deberes, extralimitan el ejercicio de derechos y funciones o incurren en prohibiciones, pues su fin no solo es reprobar la comisión de faltas disciplinarias sino también prevenir conductas que afecten el orden jurídico que rige las relaciones entre los asociados y las autoridades públicas.",
      "Por su parte, el artículo 209 de la Ley 1952 de 2019 (Código General Disciplinario) dispone:",
      "> “ARTÍCULO 209. DECISIÓN INHIBITORIA. Cuando la información o queja sea manifiestamente temeraria o se refiera a hechos disciplinariamente irrelevantes o de imposible ocurrencia o sean presentados de manera absolutamente inconcreta o difusa, o cuando la acción no puede iniciarse, el funcionario de plano se inhibirá de iniciar actuación alguna. Contra esta decisión no procede recurso.”",
      `En el presente caso, este despacho encuentra que ${c.v("causal")}, por las siguientes razones:`, ...c.texto("razones"),
      "Con fundamento en lo anterior, este despacho concluye que no es posible dar inicio a una actuación disciplinaria, siendo procedente dar aplicación al artículo 209 de la Ley 1952 de 2019.",
      c.merito(), "# RESUELVE",
      ...c.ordena([`**INHIBIRSE** de iniciar acción disciplinaria dentro de la radicación ${c.rad}, de conformidad con lo expuesto en la parte motiva de esta providencia.`, "**ARCHIVAR** el expediente previa anotación en el libro radicador.", "Contra la presente decisión no procede recurso alguno, conforme al artículo 209 de la Ley 1952 de 2019."])] },

  archivo_indagacion:{ g:"Indagación previa", n:"Auto de archivo de indagación previa", fmt:["AUTO DE ARCHIVO DE INDAGACIÓN PREVIA","F-PGTHSG16-02","02",V], cierre:COM, indeterminado:true, quejoso:true,
    campos:[{...HECHOS,l:"Antecedentes",h:"ANTECEDENTES: origen de la queja o informe y hechos"}, F_INDAG, FHECHOS, {k:"recaudadas",l:"Pruebas recaudadas (una por línea)",t:"lista",h:"PRUEBA RECAUDADA"}, {k:"valoracion",l:"Valoración del caso",t:"area",h:"VALORACIÓN DE LAS PRUEBAS y por qué no se logró identificar al posible autor"}],
    asunto:"Auto que ordena archivo de Indagación Previa",
    cuerpo:c=>["# ASUNTO A TRATAR", "Procede el despacho a evaluar la indagación previa de la referencia, de conformidad con lo dispuesto en los artículos 90, 208 y 224 del Código General Disciplinario (Ley 1952 de 2019, modificada por la Ley 2094 de 2021).",
      "# ANTECEDENTES", ...c.texto("hechos"), "# ACTUACIONES PROCESALES",
      `Mediante auto del ${c.fecha("fIndagacion")}, la ${OFICINA} profirió auto de Indagación Previa, en identificación e individualización de responsables, bajo las finalidades previstas en el artículo 208 de la Ley 1952 de 2019, modificado por el artículo 34 de la Ley 2094 de 2021.`,
      "En esta etapa procesal obran las siguientes pruebas:", ...c.lista("recaudadas"), "# CONSIDERACIONES",
      "El trámite se rige por el procedimiento establecido en el Código General Disciplinario, por tratarse de una indagación que se abrió bajo su vigencia, y con primacía del debido proceso consagrado en el artículo 29 de la Constitución Política.",
      "Los servidores públicos están al servicio del Estado y de la comunidad y son responsables del servicio que prestan, por lo que la administración puede exigirles el cumplimiento estricto de sus deberes y sancionar a quienes incurran en faltas disciplinarias. Precisamente por ello, la actuación disciplinaria debe adelantarse con apego a las reglas probatorias que garantizan que cualquier reproche recaiga sobre una persona determinada y con fundamento en pruebas legalmente producidas.",
      "# VALORACIÓN PROBATORIA",
      "En virtud de lo establecido en los artículos 147, 148 y 159 del C.G.D., toda decisión interlocutoria y el fallo deben fundarse en pruebas legalmente producidas y aportadas al proceso, para buscar la verdad real, y las pruebas deben apreciarse conjuntamente, de acuerdo con las reglas de la sana crítica. La carga de la prueba corresponde al Estado.",
      ...c.texto("valoracion"),
      "Así las cosas, agotadas las posibilidades probatorias razonablemente derivadas de los hechos, y al no haber sido posible identificar ni individualizar al posible autor de la conducta denunciada, no se satisfacen los presupuestos para continuar con la actuación, razón por la cual procede el archivo de la indagación previa.",
      "Esta decisión no constituye un pronunciamiento sobre la veracidad de los hechos narrados ni sobre la responsabilidad disciplinaria de servidor alguno. Al respecto, el Código General Disciplinario establece:", Q224,
      c.merito(), "# RESUELVE",
      ...c.ordena(["Declarar que no existe mérito suficiente para continuar con el trámite de la actuación disciplinaria y, en consecuencia, ordenar el **ARCHIVO** de la Indagación Previa No. "+c.rad+", conforme lo expuesto en la parte motiva de esta decisión.",
        "La presente decisión no constituye cosa juzgada material; en virtud de ello, si a futuro se aportan serios elementos de juicio que permitan la iniciación de la acción disciplinaria, se procederá a emitir la actuación correspondiente.",
        comunicarQuejoso(c), "Contra la presente decisión procede el recurso de apelación, conforme lo establece el artículo 134 del C.G.D.", "Realizar las desanotaciones de rigor en el libro radicador del despacho."])] },

  remision:{ g:"Indagación previa", n:"Auto de remisión por competencia", fmt:["AUTO","F-PGTHSG16-17","02","08-05-2017"], cierre:COM, sinInv:true,
    campos:[{...HECHOS,l:"Antecedentes",h:"ANTECEDENTES: quién informó, cuándo y qué hechos"}, {k:"destino",l:"Entidad competente",h:"ENTIDAD COMPETENTE"}, {k:"razones",l:"Por qué no es competente la Oficina",t:"area",h:"POR QUÉ LA OFICINA NO ES COMPETENTE en este caso"}, {k:"fiscalia",l:"¿Compulsar copias a la Fiscalía?",t:"sel",o:["No","Sí"]}],
    cuerpo:c=>[`Procede ${c.jefe} del ${ENTIDAD}, de conformidad con lo establecido en los artículos 2, 91, 92 y 98 del C.G.D., a remitir por competencia la actuación radicada bajo el No. ${c.rad} a ${c.v("destino")}, previos los siguientes:`,
      "# ANTECEDENTES", ...c.texto("hechos"), "# CONSIDERACIONES",
      "De conformidad con el artículo 92 de la Ley 1952 de 2019, modificado por el artículo 13 de la Ley 2094 de 2021, corresponde a las entidades y órganos del Estado disciplinar a sus servidores, salvo que la competencia esté asignada a otras autoridades y sin perjuicio del poder preferente de la Procuraduría General de la Nación.",
      ...c.texto("razones"),
      `En consecuencia, este despacho carece de competencia para continuar con el conocimiento de la actuación, y la remitirá a ${c.v("destino")} para que adelante el trámite que en derecho corresponda.`,
      c.val("fiscalia")==="Sí" && "Por otra parte, dado que se informa la posible existencia de un delito, es procedente remitir copia de las presentes diligencias a la Fiscalía General de la Nación para lo de su competencia.",
      c.merito(), "# RESUELVE",
      ...c.ordena([`Remitir por competencia el expediente radicado bajo el número ${c.rad} a ${c.v("destino")}, para lo de su competencia.`, c.val("fiscalia")==="Sí" && "Compulsar copias de las presentes actuaciones a la Fiscalía General de la Nación, para lo de su competencia.", COM129])] },

  apertura:{ g:"Investigación", n:"Auto de apertura de investigación", fmt:["AUTO DE APERTURA DE INVESTIGACIÓN DISCIPLINARIA","F-PGTHSG16-03","02",V], cierre:NOT, com:true,
    campos:[HECHOS, FHECHOS, {...F_INDAG,l:"Fecha del auto de indagación previa (si hubo)"}, {k:"recaudadas",l:"Pruebas recaudadas en la indagación (una por línea)",t:"lista",h:"PRUEBA RECAUDADA"}, {k:"relevante",l:"Hecho con relevancia disciplinaria",t:"area",h:"HECHO QUE SE INVESTIGA, con fecha y deber o prohibición presuntamente desconocidos"}, PRUEBAS],
    asunto:"Auto que ordena la apertura de investigación disciplinaria (artículo 211 de la Ley 1952 de 2019)",
    cuerpo:c=>["# HECHOS", ...c.texto("hechos"),
      ...(c.val("fIndagacion") ? ["# ACTUACIONES PROCESALES", `Mediante auto del ${c.fecha("fIndagacion")} se inició la indagación previa No. ${c.rad}, bajo las finalidades previstas en el artículo 208 de la Ley 1952 de 2019, modificado por el artículo 34 de la Ley 2094 de 2021, para identificar el o los posibles autores de la falta disciplinaria.`, "# PRUEBAS RECAUDADAS", "En desarrollo de la indagación previa en cita, se recaudaron las pruebas que se enuncian a continuación:", ...c.lista("recaudadas")] : []),
      "# CONSIDERACIONES Y HECHOS DISCIPLINARIAMENTE RELEVANTES", "El artículo 211 de la Ley 1952 de 2019 establece:",
      "> “ARTÍCULO 211. PROCEDENCIA DE LA INVESTIGACIÓN DISCIPLINARIA. Cuando, con fundamento en la queja, en la información recibida o en la indagación previa se identifique al posible autor o autores de la falta disciplinaria, el funcionario iniciará la investigación disciplinaria.”",
      "A su vez, el artículo 212 de la misma ley preceptúa:",
      "> “ARTÍCULO 212. FINES Y TRÁMITE DE LA INVESTIGACIÓN. La investigación tendrá como fines verificar la ocurrencia de la conducta, determinar si es constitutiva de falta disciplinaria o si se ha actuado al amparo de una causal de exclusión de la responsabilidad. Para el adelantamiento de la investigación, el funcionario competente hará uso de los medios de prueba legalmente reconocidos y podrá, a solicitud del vinculado, oírlo en versión libre. La investigación se limitará a los hechos objeto de denuncia, queja o iniciación oficiosa y los que le sean conexos.”",
      `De acuerdo con lo recaudado, se identifica como posible${c.inv.varios?"s autores":" autor"} de la presunta falta disciplinaria ${c.inv.datos("a")}, del ${ENTIDAD}.`,
      "De acuerdo con lo expuesto, se investigará en esta actuación disciplinaria el siguiente hecho con relevancia disciplinaria:", ...c.texto("relevante"),
      "En atención a lo manifestado, se dispondrá el inicio de investigación formal, con el objeto de verificar la ocurrencia de la conducta, determinar si es constitutiva de falta disciplinaria o si se ha actuado al amparo de una causal de exclusión de responsabilidad, de conformidad con el artículo 212 de la Ley 1952 de 2019.",
      c.merito(), "# RESUELVE",
      ...c.ordena([
        `**ABRIR INVESTIGACIÓN DISCIPLINARIA No. ${c.rad}** en contra ${c.inv.datos("de")}, del ${ENTIDAD} para la época de los hechos, conforme lo expuesto en la parte motiva del presente proveído.`,
        ["Ordenar la práctica de las siguientes pruebas:", ...c.lista("pruebas"), `- Ordénese la práctica de Inspección Disciplinaria de la hoja de vida ${c.inv.con("de")}, con la finalidad de verificar la experiencia en el sector público, formación académica, tiempo de permanencia en el cargo, alcance de las funciones y situaciones administrativas para la época de los hechos, de conformidad con los artículos 185 y 186 de la Ley 1952 de 2019. Fíjese para tal fin el día [[FECHA Y HORA DE LA INSPECCIÓN]] en la ${OFICINA}, para lo cual se informará previamente a la Oficina Asesora de Talento Humano.`],
        ["Se adelantarán las siguientes diligencias:",
          "3.1. Informar a la Viceprocuraduría General de la Nación y a la Procuraduría Regional de Nariño con funciones de Instrucción el inicio de la investigación disciplinaria, para que decida sobre el ejercicio del poder disciplinario preferente.",
          `3.2. Solicitar a la Oficina de Talento Humano constancia sobre antecedentes laborales disciplinarios internos, y que certifique la relación con la entidad, la última dirección residencial y correo electrónico registrados en la hoja de vida, el sueldo mensual devengado durante los últimos cinco (5) años y, en caso de desvinculación, el período durante el cual ejerció el cargo.`,
          `3.3. Notificar personalmente ${c.inv.con("a")} la determinación tomada en esta providencia, advirtiendo que contra la misma no procede recurso alguno y que deberá suministrar la dirección en la cual recibirá las comunicaciones o la dirección de correo electrónico en caso de que por escrito acepte ser notificad${c.inv.o} de esta manera. Adicionalmente se le indica que tiene derecho a designar defensor. En caso de que no pudiere notificarse personalmente, se fijará edicto en los términos del artículo 127 de la Ley 1952 de 2019, modificado por el artículo 23 de la Ley 2094 de 2021.`,
          "3.4. Obtener de la página web de la Procuraduría General de la Nación los antecedentes disciplinarios, de conformidad con el numeral 4 del artículo 215 de la Ley 1952 de 2019, modificado por el artículo 37 de la Ley 2094 de 2021."],
        `Informar ${c.inv.con("a")} el derecho que tiene de rendir versión libre en caso de que así lo solicite, advirtiendo que puede asistir en compañía de su abogado de confianza si así lo desea.`,
        [`Poner en conocimiento de la parte investigada el contenido del parágrafo del artículo 161 de la Ley 1952 de 2019, modificado por el artículo 29 de la Ley 2094 de 2021:`,
          "> “PARÁGRAFO. En la etapa de investigación o juzgamiento, el disciplinable podrá confesar o aceptar su responsabilidad respecto de los hechos disciplinariamente relevantes enunciados en la apertura de la investigación o en los cargos formulados en el pliego.”",
          "Igualmente, los beneficios de la confesión o aceptación de cargos previstos en el artículo 162 de la Ley 1952 de 2019, modificado por el artículo 30 de la Ley 2094 de 2021:",
          "> “(…) Si la confesión o aceptación de cargos se produce en la etapa de investigación, las sanciones de inhabilidad, suspensión o multa se disminuirán hasta la mitad. Si se produce en la etapa de juzgamiento, se reducirán en una tercera parte. El anterior beneficio no se aplicará cuando se trate de las faltas gravísimas contenidas en el artículo 52 de este código. En el evento en que la confesión o aceptación de cargos sea parcial, se procederá a la ruptura de la unidad procesal en los términos de esta ley. (…)”"],
        `Comisionar a ${c.comisionado}, para que practique las diligencias ordenadas y las demás que surjan de las anteriores, sean pertinentes y tiendan a esclarecer los hechos objeto de la presente investigación.`,
        COPIAS116 ], "ARTÍCULO ")] },

  prorroga:{ g:"Investigación", n:"Auto de prórroga de la investigación", fmt:["AUTO POR MEDIO DEL CUAL SE PRORROGA INVESTIGACION DISCIPLINARIA","F-PGTHSG16-13","03",V], cierre:NOT, linea:true,
    campos:[F_APERT, {k:"motivo",l:"Motivo de la prórroga",t:"sel",o:["3 meses: hacen falta pruebas","6 meses: se investiga a dos o más personas","6 meses: se investigan varias faltas"]}, {k:"razones",l:"Pruebas que faltan y por qué importan (solo 3 meses)",t:"area",h:"PRUEBAS QUE FALTAN y cómo pueden modificar la situación jurídica del disciplinable"}, {...PRUEBAS,l:"Pruebas que se ordenan (una por línea, si las hay)"}],
    cuerpo:c=>{ const tres = c.val("motivo").startsWith("3"), plazo = tres ? "tres (3) meses" : "seis (6) meses";
      return [`Que, mediante auto del ${c.fecha("fApertura")}, el despacho profirió auto de apertura de investigación disciplinaria No. ${c.rad} en contra ${c.inv.con("de")}.`,
      "Que el artículo 213 de la Ley 1952 de 2019, modificado por el artículo 36 de la Ley 2094 de 2021, dispone:",
      "> “La investigación tendrá una duración de seis (6) meses, contados a partir de la decisión de apertura. Este término podrá prorrogarse hasta en otro tanto, cuando en la misma actuación se investiguen varias faltas o a dos (2) o más servidores o particulares en ejercicio de función pública y culminará con el archivo definitivo o la notificación de la formulación del pliego de cargos. (…)",
      "> Con todo, si hicieren falta pruebas que puedan modificar la situación jurídica del disciplinable, los términos previstos en los incisos anteriores se prorrogarán hasta por tres (3) meses más. Vencido el cual, si no ha surgido prueba que permita formular cargos se archivará definitivamente la actuación.”",
      ...(tres ? [...c.texto("razones"), "En consecuencia, para garantizar el debido proceso y el principio de investigación integral, se hace necesario prorrogar el término de la investigación disciplinaria por tres (3) meses más, de conformidad con el artículo citado."]
        : [`Así las cosas, teniendo en cuenta que en la investigación de la referencia ${c.val("motivo").includes("varias faltas")?"se investigan varias faltas":"se investiga a dos o más servidores"}, y atendiendo lo establecido en el artículo 213 del Código General Disciplinario, se dispone prorrogar la presente investigación disciplinaria por el término de seis (6) meses más.`]),
      c.merito(), "# DISPONE",
      ...c.ordena([`Prorrogar por ${plazo} más el término de la investigación disciplinaria No. ${c.rad}.`,
        (tres||c.val("pruebas")) && ["Ordenar la práctica de las siguientes pruebas:", ...c.lista("pruebas")],
        "Notifíquese la presente decisión a los sujetos procesales de conformidad con lo establecido en el artículo 123 de la Ley 1952 de 2019."])]; } },

  cierre:{ g:"Investigación", n:"Auto de cierre y traslado de alegatos", fmt:["AUTO DE CIERRE DE INVESTIGACIÓN Y TRASLADO DE ALEGATOS PRECALIFICATORIOS","F-PGTHSG16-11","02",V], cierre:NOT, linea:true, campos:[],
    cuerpo:c=>["En cumplimiento de lo dispuesto en el artículo 220 de la Ley 1952 de 2019, y teniendo en cuenta que en el proceso de la referencia se han recaudado las pruebas que permiten la evaluación de las diligencias o se encuentra vencido el término de la investigación, se declara cerrada la investigación y se ordena correr traslado por el término de diez (10) días para que los sujetos procesales puedan presentar alegatos previos a la evaluación de la investigación.",
      c.merito(), "# DISPONE",
      ...c.ordena([`**DECLARAR CERRADA** la presente investigación, adelantada en contra ${c.inv.datos("de")}, del ${ENTIDAD} para la época de los hechos.`,
        "Correr traslado por el término de diez (10) días para que los sujetos procesales puedan presentar alegatos previos a la evaluación de la investigación, de conformidad con el artículo 220 de la Ley 1952 de 2019.",
        "Contra la presente decisión no procede ningún recurso.", "Notifíquese esta decisión conforme lo estipulado en el artículo 123 de la Ley 1952 de 2019."])] },

  archivo_investigacion:{ g:"Investigación", n:"Auto de archivo de investigación", fmt:["AUTO DE ARCHIVO DE INVESTIGACIÓN DISCIPLINARIA","F-PGTHSG16-04","02",V], cierre:"NOTIFÍQUESE, COMUNÍQUESE Y CÚMPLASE", quejoso:true,
    campos:[HECHOS, FHECHOS, F_APERT, {k:"recaudadas",l:"Pruebas recaudadas (una por línea)",t:"lista",h:"PRUEBA RECAUDADA"}, {k:"causal",l:"Causal de terminación (artículo 90)",t:"sel",elegir:1,h:"CAUSAL DEL ARTÍCULO 90",o:["el hecho atribuido no existió","la conducta no está prevista en la ley como falta disciplinaria","la persona investigada no cometió la conducta","existe una causal de exclusión de responsabilidad","la actuación no podía iniciarse o proseguirse"]}, {k:"valoracion",l:"Análisis del caso",t:"area",h:"ANÁLISIS DEL CASO: valoración de las pruebas, versión libre y alegatos"}],
    asunto:"Auto que ordena la terminación y archivo de la investigación disciplinaria",
    cuerpo:c=>["# HECHOS", ...c.texto("hechos"), "# ACTUACIONES PROCESALES", `Mediante auto del ${c.fecha("fApertura")} se dio apertura a la investigación disciplinaria No. ${c.rad} en contra ${c.inv.con("de")}.`, "# PRUEBAS RECAUDADAS", ...c.lista("recaudadas"), "# CONSIDERACIONES",
      `Atendiendo lo reglado en los artículos 92, 93 y 221 del C.G.D., corresponde a este despacho evaluar y calificar el mérito de la investigación disciplinaria adelantada contra ${c.inv.con("el")}.`,
      "El trámite se rige por el procedimiento establecido en el Código General Disciplinario, con primacía del debido proceso establecido en el artículo 29 de la Constitución Política.",
      "Vencido el término para alegar previamente a la calificación de la investigación, y a partir del artículo 221 del C.G.D., modificado por el artículo 38 de la Ley 2094 de 2021, este despacho evaluará el mérito de las pruebas recaudadas legalmente, partiendo de su apreciación conjunta y bajo las reglas de la sana crítica, como establece el artículo 159 del C.G.D.",
      "**Del caso en particular:**", ...c.texto("valoracion"),
      `De conformidad con lo expuesto y con el material probatorio recaudado, este despacho concluye que ${c.v("causal")}. Al respecto, la Ley 1952 de 2019 establece:`,
      "> “ARTÍCULO 90. TERMINACIÓN DEL PROCESO DISCIPLINARIO. En cualquier etapa de la actuación disciplinaria en que aparezca plenamente demostrado que el hecho atribuido no existió, que la conducta no está prevista en la ley como falta disciplinaria, que el disciplinado no la cometió, que existe una causal de exclusión de responsabilidad, o que la actuación no podía iniciarse o proseguirse, el funcionario del conocimiento, mediante decisión motivada, así lo declarará y ordenará el archivo definitivo de las diligencias, la que será comunicada al quejoso.”", Q224,
      c.merito(), "# RESUELVE",
      ...c.ordena(["Declarar que no existe mérito suficiente para continuar con el trámite de esta actuación disciplinaria, conforme lo expuesto en la parte motiva de esta decisión.",
        `Como consecuencia de lo anterior, se dispone la **TERMINACIÓN Y ARCHIVO** de la Investigación Disciplinaria No. ${c.rad}, seguida en contra ${c.inv.datos("de")}, del ${ENTIDAD} para la época de los hechos.`,
        `Notifíquese la presente decisión ${c.inv.con("a")}, de conformidad con los artículos 122 y 123 del C.G.D.`,
        "Contra la presente decisión procede el recurso de apelación, de conformidad con lo dispuesto en el artículo 134 de la Ley 1952 de 2019.", comunicarQuejoso(c)])] },

  pruebas:{ g:"Pruebas", n:"Auto que decreta pruebas", fmt:["AUTO POR MEDIO DEL CUAL SE DECRETA PRUEBAS EN ETAPA PROCESAL","F-PGTHSG16-23","03",V], cierre:COM, linea:true, indeterminado:true,
    campos:[{k:"razones",l:"Por qué se necesitan",t:"area",h:"QUÉ SE INVESTIGA y por qué hacen falta estas pruebas"}, PRUEBAS],
    cuerpo:c=>[Q147, Q148, ...c.texto("razones"),
      "En consecuencia, el despacho ve la necesidad de ordenar la práctica de pruebas que resultan conducentes, por ser los medios legalmente idóneos para demostrar los hechos objeto de la actuación; pertinentes, por guardar relación directa con ellos; y útiles, porque aportan elementos de juicio necesarios para adoptar la decisión que en derecho corresponda.",
      c.merito("conforme lo ordenan los artículos 147, 148, 150 y 152 del Código General Disciplinario"), "# RESUELVE", ...c.ordena([["Ordenar la práctica de las siguientes pruebas:", ...c.lista("pruebas")], COM129])] },

  reiteracion:{ g:"Pruebas", n:"Auto de reiteración de pruebas", fmt:["AUTO POR MEDIO DEL CUAL SE DECRETA PRUEBAS EN ETAPA PROCESAL","F-PGTHSG16-23","03",V], cierre:COM, linea:true, indeterminado:true,
    campos:[{k:"fAuto",l:"Fecha del auto que ordenó las pruebas",t:"date",h:"FECHA DEL AUTO"}, {...PRUEBAS,l:"Pruebas que se reiteran (una por línea)",h:"PRUEBA QUE SE REITERA"}, {k:"oficios",l:"Oficios enviados y su fecha",h:"NÚMERO Y FECHA DE LOS OFICIOS ENVIADOS"}],
    cuerpo:c=>[Q147, Q148, `Mediante auto del ${c.fecha("fAuto")} se ordenó, entre otras, la práctica de las siguientes pruebas:`, ...c.lista("pruebas"),
      `La ${OFICINA}, en cumplimiento del auto antes mencionado, envió ${c.v("oficios")}; no obstante, hasta la fecha no se ha obtenido respuesta.`,
      "Con base en lo expuesto, se hace necesario impartir un nuevo impulso procesal con el fin de garantizar el cumplimiento de lo ordenado. Por lo anterior, se insta a las dependencias encargadas a que los documentos y demás pruebas decretadas que a la fecha no han sido entregadas sean remitidas dentro de los términos establecidos, para evitar dilaciones injustificadas que puedan afectar al proceso.",
      c.merito("conforme lo ordenan los artículos 147, 148, 150 y 152 del Código General Disciplinario"), "# RESUELVE", ...c.ordena([["Reiterar la solicitud de las siguientes pruebas:", ...c.lista("pruebas")], COM129])] },

  reprogramacion:{ g:"Pruebas", n:"Auto que reprograma una diligencia", fmt:["AUTO POR MEDIO DEL CUAL SE DECRETA PRUEBAS EN ETAPA PROCESAL","F-PGTHSG16-23","03",V], cierre:COM, linea:true, indeterminado:true,
    campos:[{k:"fAuto",l:"Fecha del auto que fijó la diligencia",t:"date",h:"FECHA DEL AUTO"}, {k:"diligencia",l:"Diligencia y fecha inicial",h:"DILIGENCIA Y FECHA INICIAL",ph:"Ej: el testimonio de… fijado para el…"}, {k:"razones",l:"Motivo del aplazamiento",t:"area",h:"QUIÉN PIDIÓ EL APLAZAMIENTO, cuándo y por qué"}, {k:"nuevas",l:"Nuevas fechas (una diligencia por línea)",t:"lista",h:"DILIGENCIA, NUEVA FECHA Y HORA"}],
    cuerpo:c=>[Q147, Q148, `Mediante auto del ${c.fecha("fAuto")} se decretó ${c.v("diligencia")}.`, ...c.texto("razones"),
      "En garantía del derecho de defensa y contradicción, el despacho considera procedente reprogramar la práctica de la diligencia.", c.merito(), "# RESUELVE",
      ...c.ordena([[`Fijar como nueva fecha y hora para la práctica de las diligencias, en la ${OFICINA}, las siguientes:`, ...c.lista("nuevas")], COM129])] },

  incorporacion:{ g:"Pruebas", n:"Auto de incorporación de pruebas", fmt:["AUTO","F-PGTHSG16-17","02","08-05-2017"], cierre:COM, linea:true, indeterminado:true,
    campos:[{k:"remite",l:"Quién aportó los documentos",h:"QUIÉN APORTÓ LOS DOCUMENTOS"}, {k:"fSolicitud",l:"Fecha en que llegaron",t:"date",h:"FECHA"}, {k:"docs",l:"Documentos (uno por línea)",t:"lista",h:"DOCUMENTO QUE SE INCORPORA"}, {k:"razones",l:"Por qué son pertinentes",t:"area",h:"RELACIÓN DE LOS DOCUMENTOS CON LOS HECHOS"}],
    cuerpo:c=>[`Que el ${c.corta("fSolicitud")} se allegaron a este despacho, por parte de ${c.v("remite")}, los siguientes documentos:`, ...c.lista("docs"), ...c.texto("razones"),
      "Que, para el perfeccionamiento de la presente actuación, y en atención a la conducencia y pertinencia de las pruebas aportadas, las cuales guardan relación directa con los hechos,",
      c.merito("conforme a lo dispuesto en los artículos 147, 148, 150 y 151 del Código General Disciplinario"), "# RESUELVE",
      ...c.ordena([`Incorporar en calidad de prueba, dentro del expediente No. ${c.rad}, los documentos citados en la parte considerativa de esta providencia, allegados a este despacho por parte de ${c.v("remite")}.`, "Comunicar la presente decisión a los sujetos procesales, indicando que contra la misma no procede recurso alguno. Para tal efecto, líbrese la respectiva comunicación."])] },

  copias:{ g:"Solicitudes y defensa", n:"Auto que accede a copias", fmt:["AUTO","F-PGTHSG16-17","03",V], cierre:COM, linea:true, campos:SOLIC,
    cuerpo:c=>[`Mediante ${c.v("medio")} del ${c.corta("fSolicitud")}, se recibió en este despacho la solicitud presentada por ${c.inv.con("el")}, mediante la cual requiere copia del expediente No. ${c.rad}.`,
      "Frente a lo anterior, el despacho considera que es procedente acceder a la petición, por cuanto constituye, dentro del orden constitucional y legal, garantía del derecho de defensa y contradicción de la parte investigada, conforme al numeral 4 del artículo 110 y al numeral 7 del artículo 112 de la Ley 1952 de 2019.",
      c.merito(), "# RESUELVE",
      ...c.ordena([`Acceder a la petición presentada por ${c.inv.con("el")}, de conformidad con la parte motiva de esta decisión.`, `Ordenar la expedición y entrega de copia íntegra del expediente No. ${c.rad}.`,
        "Comunicar la presente decisión a la parte peticionaria, indicando que contra la misma no procede recurso alguno y que debe guardar la respectiva reserva. Para tal efecto, líbrese la respectiva comunicación indicando la fecha de la providencia y la determinación tomada."])] },

  version_libre:{ g:"Solicitudes y defensa", n:"Auto que fija versión libre", fmt:["AUTO","F-PGTHSG16-17","03",V], cierre:COM, linea:true, campos:[...SOLIC, {k:"fDiligencia",l:"Fecha de la versión libre",t:"date",h:"FECHA DE LA VERSIÓN LIBRE"}, {k:"hora",l:"Hora",t:"time",h:"HORA"}],
    cuerpo:c=>[`Mediante ${c.v("medio")} del ${c.corta("fSolicitud")}, ${c.inv.con("el")} solicitó a este despacho ser escuchad${c.inv.o} en versión libre dentro del proceso No. ${c.rad}.`,
      "Frente a dicha solicitud, y en observancia del debido proceso y del derecho de defensa y contradicción, este despacho considera procedente fijar fecha para la recepción de la versión libre, conforme al numeral 3 del artículo 112 de la Ley 1952 de 2019.",
      c.merito(), "# RESUELVE",
      ...c.ordena([`Acceder a la petición presentada por ${c.inv.con("el")}. Para tal fin, fíjese el día ${c.corta("fDiligencia")}, a las ${c.v("hora")}, en la ${OFICINA}, para adelantar la diligencia de versión libre, a la que podrá asistir en compañía de su abogado de confianza si así lo desea.`,
        "Comunicar la presente decisión a la parte peticionaria, indicando que contra la misma no procede recurso alguno. Para tal efecto, líbrese la respectiva comunicación."])] },

  negar:{ g:"Solicitudes y defensa", n:"Auto que niega una solicitud", fmt:["AUTO","F-PGTHSG16-17","03",V], cierre:COM, linea:true,
    campos:[...SOLIC, {k:"pide",l:"Qué solicitó",h:"QUÉ SOLICITÓ",ph:"Ej: ampliación del término para alegar"}, {k:"clase",l:"La solicitud es de",t:"sel",elegir:1,o:["copias (procede reposición)","pruebas en investigación (procede reposición)","otra clase (sin recurso)"]}, {k:"razones",l:"Razones para negarla",t:"area",h:"RAZONES PARA NEGAR LA SOLICITUD"}],
    cuerpo:c=>{ const repone = c.val("clase").includes("reposición");
      return [`Mediante ${c.v("medio")} del ${c.corta("fSolicitud")}, ${c.inv.con("el")} solicitó ${c.v("pide")}, dentro del proceso disciplinario No. ${c.rad}.`,
      "Frente a lo anterior, el despacho considera que no es procedente acceder a la petición, por las siguientes razones:", ...c.texto("razones"), c.merito(), "# RESUELVE",
      ...c.ordena([`**NEGAR** la solicitud presentada por ${c.inv.con("el")}, tendiente a obtener ${c.v("pide")}, dentro del proceso disciplinario No. ${c.rad}, de conformidad con la parte motiva de esta decisión.`,
        repone ? "Notificar la presente decisión conforme al artículo 123 de la Ley 1952 de 2019, advirtiendo que contra la misma procede el recurso de reposición, de conformidad con el artículo 133 de la Ley 1952 de 2019, modificado por el artículo 27 de la Ley 2094 de 2021, el cual deberá interponerse en los términos del artículo 131 del C.G.D."
          : `Comunicar la presente decisión a la parte peticionaria, indicando que contra la misma ${c.val("clase")?"no procede recurso alguno":"[[INDICAR SI PROCEDE RECURSO: hay reposición si se niegan copias o pruebas (artículo 133)]]"}. Para tal efecto, líbrese la respectiva comunicación indicando la fecha de la providencia y la determinación tomada.`])]; } },

  personeria:{ g:"Solicitudes y defensa", n:"Auto que reconoce personería", fmt:["AUTO POR MEDIO DEL CUAL SE RECONOCE PERSONERÍA","F-PGTHSG16-15","01","[[FECHA DEL FORMATO]]"], cierre:COM, linea:true,
    campos:[...SOLIC, {k:"apoderado",l:"Nombre de quien ejerce la defensa",h:"NOMBRE DEL ABOGADO O ABOGADA",per:["Apoderado","nombre"]}, {k:"ccApoderado",l:"Cédula",h:"NÚMERO DE CÉDULA",per:["Apoderado","documento"]}, {k:"tp",l:"Tarjeta profesional",h:"NÚMERO DE T.P."}, {k:"correo",l:"Correo para enviar copias (si las pidió)",h:"CORREO",per:["Apoderado","email"]}],
    cuerpo:c=>{ const ap = `**${c.v("apoderado").toUpperCase()}**, con cédula de ciudadanía No. ${c.v("ccApoderado")} y T.P. No. ${c.v("tp")} del Consejo Superior de la Judicatura`;
      return [`Mediante ${c.v("medio")} del ${c.corta("fSolicitud")}, ${ap}, allegó a este despacho memorial poder otorgado por ${c.inv.con("el")}, para asumir su representación dentro del proceso No. ${c.rad}, de conformidad con las facultades señaladas en los artículos 110 y 112 de la Ley 1952 de 2019.`,
      "Habida cuenta de que el memorial poder cumple con las solemnidades legales, y en aras de garantizar el debido proceso y el derecho de defensa y contradicción, este despacho procederá a su reconocimiento.", c.merito(), "# DISPONE",
      ...c.ordena([`**RECONOCER** personería jurídica a ${ap}, para actuar en defensa ${c.inv.con("de")}, dentro del proceso No. ${c.rad}, de conformidad con el memorial poder que se adjunta al expediente.`,
        c.val("correo") && `**ORDENAR** la expedición y entrega de copia íntegra, legible y en orden cronológico del expediente disciplinario No. ${c.rad}, en formato digital PDF, al correo electrónico ${c.v("correo")}, con la advertencia de guardar la respectiva reserva.`, COM129])]; } },

  defensor:{ g:"Solicitudes y defensa", n:"Auto que designa defensor de oficio", fmt:["AUTO POR MEDIO DEL CUAL SE DESIGNA DEFENSOR DE OFICIO","F-PGTHSG16-21","03",V], cierre:COM, linea:true,
    campos:[{k:"providencia",l:"Decisión que no se pudo notificar",t:"sel",o:["pliego de cargos","auto de apertura de investigación disciplinaria"]}, {k:"fAuto",l:"Fecha de esa decisión",t:"date",h:"FECHA DE LA DECISIÓN"}, {k:"oficios",l:"Oficio de citación y su fecha",h:"NÚMERO Y FECHA DEL OFICIO DE CITACIÓN"}, {k:"edicto",l:"Fechas del edicto",h:"FECHAS DE FIJACIÓN Y DESFIJACIÓN",ph:"Ej: del 24 al 26 de noviembre de 2026"}, {k:"destino",l:"A quién se solicita",t:"sel",o:["la Defensoría del Pueblo - Regional Nariño","el consultorio jurídico de una universidad legalmente reconocida"]}],
    cuerpo:c=>[`Mediante decisión del ${c.fecha("fAuto")}, el despacho profirió ${c.v("providencia")} contra ${c.inv.datos("el")}, del ${ENTIDAD} para la época de los hechos.`,
      `En consecuencia, mediante ${c.v("oficios")}, se citó a la parte investigada para que se notificara personalmente de dicha decisión. No obstante, no compareció ante el despacho ni manifestó de forma expresa su voluntad de ser notificad${c.inv.o} por medios electrónicos. Por lo anterior, y en cumplimiento del artículo 127 de la Ley 1952 de 2019, se procedió a notificar mediante edicto, publicado ${c.v("edicto")}.`,
      "Este despacho considera que, en aras de garantizar el derecho de defensa previsto en el artículo 29 de la Constitución Política y en el artículo 15 del Código General Disciplinario, se hace necesaria la designación de defensor de oficio.",
      "El artículo 113 de la Ley 1952 de 2019 establece que “Los estudiantes de los consultorios jurídicos podrán actuar como defensores de oficio en los procesos disciplinarios según los términos previstos en la ley”, y el artículo 72 de la Ley 2094 de 2021 dispone: “Cuando se refiera a “defensor de oficio”, entiéndase “defensor público o estudiante de consultorio jurídico de universidad legalmente reconocida””.",
      c.merito(), "# RESUELVE",
      ...c.ordena([`Declarar ausente ${c.inv.con("a")}, dentro del proceso disciplinario No. ${c.rad}.`, `Solicitar a ${c.v("destino")} la designación de quien actúe como defensor de oficio ${c.inv.con("de")}, dentro del proceso No. ${c.rad}.`, `Comunicar la presente decisión ${c.inv.con("a")}.`])] },

  nulidad:{ g:"Solicitudes y defensa", n:"Auto que resuelve una nulidad", fmt:["AUTO QUE DECRETA UNA NULIDAD DE OFICIO O RESUELVE PETICIÓN DE NULIDAD","F-PGTHSG16-20","03",V], cierre:NOT, linea:true,
    campos:[...SOLIC, {k:"sentido",l:"Decisión",t:"sel",o:["Negar la nulidad","Decretar la nulidad"]}, {...HECHOS,l:"Antecedentes",h:"ANTECEDENTES de la actuación"}, {k:"razones",l:"Argumentos de la solicitud y análisis",t:"area",h:"ANÁLISIS DE CADA ARGUMENTO DE LA SOLICITUD"}, {k:"desde",l:"Si se decreta: desde qué actuación",h:"ACTUACIÓN DESDE LA CUAL SE DECRETA"}],
    cuerpo:c=>{ const niega = c.val("sentido").startsWith("Negar");
      return [`Teniendo en cuenta la solicitud de nulidad presentada por ${c.inv.con("el")} mediante ${c.v("medio")} del ${c.corta("fSolicitud")}, este despacho procede a resolverla con fundamento en el artículo 206 del Código General Disciplinario, modificado por el artículo 32 de la Ley 2094 de 2021, que establece:`,
      "> “ARTÍCULO 206. REQUISITOS DE LA SOLICITUD DE NULIDAD. La solicitud de nulidad podrá formularse hasta antes de dar traslado para alegatos de conclusión y deberá indicar en forma concreta la causal o causales respectivas, así como expresar los fundamentos de hecho y de derecho que la sustenten.”",
      "# ANTECEDENTES", ...c.texto("hechos"), "# CONSIDERACIONES", "La nulidad únicamente procede por las causales previstas en el artículo 202 de la Ley 1952 de 2019:",
      "> “ARTÍCULO 202. CAUSALES DE NULIDAD. Son causales de nulidad las siguientes: 1. La falta de competencia del funcionario para proferir el fallo. 2. La violación del derecho de defensa del investigado. 3. La existencia de irregularidades sustanciales que afecten el debido proceso.”",
      "Su declaratoria se orienta, además, por los principios del artículo 203 de la misma ley, por lo que no basta señalar una supuesta irregularidad: es necesario acreditar de qué manera encuadra en alguna de las causales legales y cómo produjo una afectación real y concreta de las garantías de los sujetos procesales.",
      ...c.texto("razones"),
      niega ? "En consecuencia, al no acreditarse ninguna causal de nulidad ni una afectación real y concreta de las garantías procesales, la solicitud será negada." : "En consecuencia, al encontrarse acreditada la causal de nulidad, se decretará en los términos que se indican a continuación.",
      c.merito(), "# RESUELVE",
      ...c.ordena([niega ? `**NEGAR** la solicitud de nulidad formulada por ${c.inv.con("el")}, de conformidad con las razones expuestas en la parte motiva de este proveído.` : `**DECRETAR LA NULIDAD** de lo actuado dentro del proceso No. ${c.rad} a partir de ${c.v("desde")}, de conformidad con las razones expuestas en la parte motiva de este proveído.`,
        `**NOTIFICAR** ${c.inv.con("a")} la determinación tomada en esta providencia, conforme a lo previsto en el artículo 123 del C.G.D., advirtiendo que contra la misma procede el recurso de reposición, de conformidad con el artículo 133 del Código General Disciplinario, modificado por el artículo 27 de la Ley 2094 de 2021, el cual deberá ser interpuesto en los términos del artículo 131 del C.G.D.`])]; } },

  correccion:{ g:"Solicitudes y defensa", n:"Auto que corrige un error formal", fmt:["AUTO POR MEDIO DEL CUAL SE CORRIGE UN ERROR FORMAL","F-PGTHSG16-23","03",V], cierre:COM, linea:true, indeterminado:true,
    campos:[{k:"fAuto",l:"Fecha del auto que se corrige",t:"date",h:"FECHA DEL AUTO QUE SE CORRIGE"}, {k:"error",l:"En qué consiste el error",t:"area",h:"EN QUÉ CONSISTE EL ERROR y cómo se advirtió"}, {k:"dice",l:"Donde dice",t:"area",h:"TEXTO ACTUAL"}, {k:"debe",l:"Debe decir",t:"area",h:"TEXTO CORREGIDO"}],
    cuerpo:c=>[...c.texto("error"),
      "El artículo 45 del Código de Procedimiento Administrativo y de lo Contencioso Administrativo (Ley 1437 de 2011) permite corregir en cualquier tiempo, de oficio o a petición de parte, los errores simplemente formales contenidos en los actos administrativos, ya sean aritméticos, de digitación, de transcripción o de omisión de palabras, sin que la corrección dé lugar a cambios en el sentido material de la decisión.",
      "La presente corrección no modifica el sentido material de la decisión ni los hechos o conductas allí señalados.", c.merito(), "# RESUELVE",
      ...c.ordena([[`Corregir el error formal contenido en el auto del ${c.fecha("fAuto")}, de la siguiente manera:`, "**Donde dice:**", ...c.texto("dice").map(t=>"> "+t), "**Debe decir:**", ...c.texto("debe").map(t=>"> "+t)], "Las demás partes del auto se mantienen sin modificación.", COM129])] },

  notificacion:{ g:"Notificaciones", n:"Notificación personal", fmt:["NOTIFICACIÓN PERSONAL","F-PGTHSG16-31","02",V], acta:true, uno:true,
    campos:[{k:"providencia",l:"Decisión que se notifica",t:"sel",o:["auto de apertura de investigación disciplinaria","pliego de cargos","auto de archivo de investigación disciplinaria","auto de archivo de indagación previa","auto de cierre y traslado de alegatos precalificatorios","auto de prórroga de la investigación"]}, {k:"fAuto",l:"Fecha de la decisión",t:"date",h:"FECHA DE LA DECISIÓN"}, {k:"folios",l:"Folios que se entregan",h:"NÚMERO DE FOLIOS"}, {k:"notifica",l:"Quien notifica (nombre y cargo)",h:"NOMBRE Y CARGO DE QUIEN NOTIFICA"}],
    cuerpo:c=>[`# ${ENTIDAD.toUpperCase()}`, "# OFICINA DE CONTROL INTERNO DISCIPLINARIO", "# NOTIFICACIÓN PERSONAL", `# Radicación No. ${c.rad}`,
      `En la fecha, ${c.hoy}, se hizo presente en la ${OFICINA} del ${ENTIDAD} ${c.inv.con("el")}, identificad${c.inv.o} con C.C. No. ${c.cedula}, con el fin de notificarse personalmente del ${c.v("providencia").toUpperCase()} del ${c.fecha("fAuto")}, proferido dentro del expediente No. ${c.rad}. Se le hace entrega de copia de la decisión en ${c.v("folios")} folios.`,
      c.val("providencia").includes("archivo") ? "Se le advierte que contra la misma procede el recurso de apelación, de conformidad con lo dispuesto en el artículo 134 de la Ley 1952 de 2019." : "Se le advierte que contra la misma no procede recurso alguno.",
      "Quien se notifica:", "", `${c.inv.nombre}`, `C.C. No. ${c.cedula}`, "Dirección de notificación: ______________________________", "Correo electrónico: ______________________________", "Celular: ____________________", "Quien notifica:", "", `**${c.v("notifica")}**`] },

  edicto:{ g:"Notificaciones", n:"Notificación por edicto", fmt:["NOTIFICACIÓN POR EDICTO","F-PGTHSG16-29","02",V], acta:true,
    campos:[{k:"providencia",l:"Decisión que se notifica",t:"sel",o:["auto de apertura de investigación disciplinaria","auto de vinculación","pliego de cargos","variación del pliego de cargos","fallo"]}, {k:"fAuto",l:"Fecha de la decisión",t:"date",h:"FECHA DE LA DECISIÓN"}, {k:"resolutiva",l:"Parte resolutiva (pégala aquí)",t:"area",h:"COPIAR LA PARTE RESOLUTIVA DE LA DECISIÓN"}, {k:"fDesfija",l:"Fecha en que se desfija",t:"date",h:"FECHA DE DESFIJACIÓN"}],
    cuerpo:c=>{ const base = `${c.inv.datos("a")}, del ${ENTIDAD} para la época de los hechos, de la decisión: ${c.v("providencia").toUpperCase()}, del ${c.fecha("fAuto")}, dentro del proceso radicado con el número ${c.rad}`;
      return [`# ${ENTIDAD.toUpperCase()}`, "# OFICINA DE CONTROL INTERNO DISCIPLINARIO", "# EDICTO",
      `La ${OFICINA} del ${ENTIDAD}, por medio del presente EDICTO, notifica ${base}, conforme al artículo 127 de la Ley 1952 de 2019, modificado por el artículo 23 de la Ley 2094 de 2021.`,
      "**NATURALEZA:** PROCESO DISCIPLINARIO", "**FUNCIONARIO COMPETENTE:** JEFE OFICINA CONTROL INTERNO DISCIPLINARIO", `**${c.etqInv.toUpperCase()}:** ${c.inv.nombre}`, `**PROVIDENCIA:** ${c.v("providencia").toUpperCase()}`, `**FECHA:** ${c.corta("fAuto").toUpperCase()}`,
      "**PARTE RESOLUTIVA:**", ...c.texto("resolutiva").map(t=>"> "+t),
      `EL PRESENTE EDICTO SE FIJA EN LUGAR PÚBLICO DE LA OFICINA DE CONTROL INTERNO DISCIPLINARIO DEL INSTITUTO DEPARTAMENTAL DE SALUD DE NARIÑO POR EL TÉRMINO DE TRES (3) DÍAS HÁBILES, HOY ${c.hoy.toUpperCase()}, SIENDO LAS OCHO (8:00) DE LA MAÑANA.`, "@firma",
      `San Juan de Pasto, ${c.fecha("fDesfija")}.`,
      `La ${OFICINA} del ${ENTIDAD} hace constar que, en la fecha, siendo las 6:00 p. m., se DESFIJA el EDICTO para notificar ${base}.`, "@firma"]; } },
};
const TIPO_POR_ESTADO = { "Indagación previa":"indagacion", "Investigación disciplinaria":"apertura", "Auto de cierre":"cierre", "Pliego de cargos":"defensor", "Inhibitorio":"inhibitorio", "Archivado":"notificacion" };

/* ---- Contexto: lo que una plantilla puede usar ---- */
function contexto(tipo, d){
  const T = TIPOS[tipo], campo = k => T.campos.find(x=>x.k===k) || {};
  const hueco = k => `[[${campo(k).h || campo(k).l || k}]]`;
  const val = k => limpio((d.campos||{})[k]);
  const lineas = k => val(k).split(/\n+/).map(s=>s.trim()).filter(Boolean);
  const invs = (d.investigados||[]).filter(p=>p.nombre && p.nombre.trim() && !SIN_IDENTIFICAR.test(p.nombre));
  const inv = grupo(invs, "NOMBRE DE LA PERSONA INVESTIGADA");
  const q = d.quejoso||{}, f = d.firmas||{};
  const jefe = `${f.jefeTrat==="f"?"la":"el"} Jefe de la ${OFICINA}`;
  return { T, invs, inv, val,
    rad: limpio(d.radicado) || "[[RADICADO]]", hoy: fechaLarga(d.fecha) || "[[FECHA]]",
    v: k => val(k).replace(/\s*\n\s*/g," ") || hueco(k),
    fecha: k => fechaLarga(val(k)) || hueco(k), corta: k => fechaCorta(val(k)) || hueco(k),
    texto: k => lineas(k).length ? lineas(k).map(s=>s.replace(/^([#>^@-])/,"\u200b$1")) : [hueco(k)],
    lista: k => (lineas(k).length ? lineas(k).map(s=>s.replace(/^[-•*]\s*/,"")) : [hueco(k)]).map(s=>"- "+s),
    quejoso: grupo(q.nombre ? [q] : [], "NOMBRE DE QUIEN PRESENTÓ LA QUEJA"), quejosoAnonimo: /an[oó]nim/i.test(q.nombre||""), esInforme: q.tipo==="Informante", q,
    cedula: invs[0] && limpio(invs[0].documento) || "[[NÚMERO DE CÉDULA]]",
    etqInv: `Investigad${inv.o}`, jefe, firmas:f,
    comisionado: limpio(f.comisionado) || "[[NOMBRE Y CARGO DE QUIEN PRACTICARÁ LAS PRUEBAS]]",
    merito: extra => `En mérito de lo expuesto${extra?`, y ${extra}`:""}, ${jefe} del ${ENTIDAD}, en uso de sus facultades legales,`,
    ordena: (items, pre="") => items.filter(Boolean).flatMap((it,i)=>{ const [a,...r] = [].concat(it); return [`**${pre}${ORD[i]}:** ${a}`, ...r]; }) };
}

/* ============================================================
   WORD: XML mínimo de un .docx
   ============================================================ */
const x = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,"").replace(/[&<>"]/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const CAB = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
function run(t, b, hl, sz){ return t ? `<w:r><w:rPr>${b?"<w:b/>":""}${sz?`<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`:""}${hl?'<w:highlight w:val="yellow"/>':""}</w:rPr><w:t xml:space="preserve">${x(t)}</w:t></w:r>` : ""; }
function runs(t, neg, sz){
  let b = !!neg, out = "";
  for(const s of t.split(/(\*\*|\[\[.*?\]\]|\{\{.*?\}\})/)){
    if(s==="**") b = !b;
    else if(s.startsWith("[[")) out += run("["+s.slice(2,-2)+"]", b, true, sz);
    else if(s.startsWith("{{")) out += run(s.slice(2,-2), b, true, sz);
    else out += run(s, b, false, sz);
  }
  return out;
}
const par = (t, pr="", neg, sz) => `<w:p><w:pPr>${pr}</w:pPr>${runs(t, neg, sz)}</w:p>`;
const CENTRO = '<w:jc w:val="center"/>', JUNTO = '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>';
function parrafo(s, pegado){ // pegado: no se separa del párrafo siguiente (la firma nunca queda sola)
  if(pegado) return parrafo(s).replace("<w:pPr>", "<w:pPr>"+(s.startsWith("# ")?"":"<w:keepNext/>"));
  if(s.startsWith("# ")) return par(s.slice(2), '<w:keepNext/>'+CENTRO, true);
  if(s.startsWith("^ ")) return par(s.slice(2), CENTRO);
  if(s.startsWith("> ")) return par(s.slice(2), '<w:ind w:left="567" w:right="567"/>', false, 20);
  if(s.startsWith("- ")) return par(s.slice(2), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
  return par(s);
}
function firma(f){
  return `<w:p><w:pPr><w:keepNext/><w:spacing w:before="700" w:after="0"/><w:jc w:val="center"/></w:pPr>${runs(limpio(f.jefe).toUpperCase()||"[[NOMBRE DE QUIEN FIRMA]]", true)}</w:p>`
    + par(limpio(f.jefeCargo) || "JEFE OFICINA DE CONTROL INTERNO DISCIPLINARIO", '<w:keepNext/>'+CENTRO, true);
}
const borde = v => ["top","left","bottom","right","insideH","insideV"].map((n,i)=>`<w:${n} w:val="${v[i]?"single":"nil"}" w:sz="4" w:space="0" w:color="000000"/>`).join("");
const celda = (w, cont, extra="") => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${extra}<w:vAlign w:val="center"/></w:tcPr>${cont}</w:tc>`;
const tabla = (cols, filas, b) => `<w:tbl><w:tblPr><w:tblW w:w="${cols.reduce((a,c)=>a+c)}" w:type="dxa"/><w:tblBorders>${borde(b)}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${cols.map(c=>`<w:gridCol w:w="${c}"/>`).join("")}</w:tblGrid>${filas.join("")}</w:tbl>`;

function documentoXML(tipo, d){
  const c = contexto(tipo, d), T = c.T, p = [];
  if(!T.acta){
    p.push(par(`RADICADO No. ${c.rad}`, CENTRO, true));
    if(T.asunto){
      const quien = c.invs.length ? c.inv.nombre.replace(/\*\*/g,"") : T.indeterminado ? "EN IDENTIFICACIÓN E INDIVIDUALIZACIÓN DE RESPONSABLES" : c.inv.nombre;
      const cargo = c.invs.length ? c.invs.map(i=>limpio(i.cargo).toUpperCase()||"[[CARGO]]").join("; ") : T.indeterminado ? "EN AVERIGUACIÓN" : "[[CARGO]]";
      const quej = c.quejosoAnonimo ? "ANÓNIMO" : limpio(c.q.nombre).toUpperCase() || "[[NOMBRE]]";
      const rows = [["Dependencia:","OFICINA DE CONTROL INTERNO DISCIPLINARIO"],["Radicación No.:",c.rad],[c.invs.length?c.etqInv+":":"Investigado(a):",quien],["Cargo y entidad:",cargo],
        [c.esInforme?"Informante:":`Quejos${TRAT[c.q.trat||"x"].o}:`,quej],[c.esInforme?"Fecha del informe:":"Fecha de la queja:",fechaCorta(d.fechaInforme).toUpperCase()||"[[FECHA]]"],["Fecha de los hechos:",c.v("fechaHechos").replace(/^[^[].*/,s=>s.toUpperCase())],["Asunto:",T.asunto]];
      p.push(tabla([2500,6338], rows.map(([a,b])=>`<w:tr><w:trPr><w:cantSplit/></w:trPr>${celda(2500,par(a,JUNTO+'<w:jc w:val="left"/>',true))}${celda(6338,par(b,JUNTO+'<w:jc w:val="left"/>',true))}</w:tr>`), [1,1,1,1,0,0]), par("",JUNTO));
    }
    p.push(par(`San Juan de Pasto, ${c.hoy}.`));
    if(T.linea) p.push(par(`**${c.invs.length?c.etqInv:"Investigado(a)"}:** ${c.invs.length?c.inv.nombre:T.indeterminado?"En averiguación de responsables":c.inv.nombre}`));
  }
  const cuerpo = T.cuerpo(c).filter(s=>s!==false && s!=null);
  cuerpo.forEach((s,i)=> p.push(s==="@firma" ? firma(c.firmas) : parrafo(s, cuerpo[i+1]==="@firma" || (!T.acta && i===cuerpo.length-1))));
  if(!T.acta) p.push(par(T.cierre, '<w:keepNext/><w:spacing w:before="280"/>'+CENTRO, true), firma(c.firmas));
  for(const [k,l] of [["proyecto","PROYECTÓ"],["reviso","REVISÓ"]]) if(limpio(c.firmas[k])) p.push(par(`${l}: ${limpio(c.firmas[k])}`, (k==="proyecto"?"<w:keepNext/>":"")+JUNTO, false, 16));
  return `${CAB}<w:document ${NS}><w:body>${p.join("")}<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="12240" w:h="18720"/><w:pgMar w:top="2268" w:right="1701" w:bottom="1701" w:left="1701" w:header="720" w:footer="500" w:gutter="0"/></w:sectPr></w:body></w:document>`;
}
const LOGO = '<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="1266825" cy="657225"/><wp:docPr id="1" name="Logo" descr="Logo del Instituto Departamental de Salud de Nariño"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="logo.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1266825" cy="657225"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const campoPag = n => `<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:instrText xml:space="preserve"> ${n} </w:instrText></w:r><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>1</w:t></w:r><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`;
function encabezadoXML(fmt){
  const chico = t => par(t, JUNTO+CENTRO, true, 16);
  const filas = [
    `<w:tr><w:trPr><w:trHeight w:val="620"/></w:trPr>${celda(2238,`<w:p><w:pPr>${JUNTO}${CENTRO}</w:pPr><w:r>${LOGO}</w:r></w:p>`,'<w:vMerge w:val="restart"/>')}${celda(6600,par(fmt[0],JUNTO+CENTRO,true,20),'<w:gridSpan w:val="3"/>')}</w:tr>`,
    `<w:tr><w:trPr><w:trHeight w:val="380"/></w:trPr>${celda(2238,par("",JUNTO),'<w:vMerge/>')}${celda(2900,chico("CÓDIGO: "+fmt[1]))}${celda(1500,chico("VERSIÓN: "+fmt[2]))}${celda(2200,chico("FECHA: "+fmt[3]))}</w:tr>`];
  return `${CAB}<w:hdr ${NS}>${tabla([2238,2900,1500,2200],filas,[1,1,1,1,1,1])}<w:p><w:pPr>${JUNTO}<w:jc w:val="right"/></w:pPr>${run("Página ",false,false,16)}${campoPag("PAGE")}${run(" de ",false,false,16)}${campoPag("NUMPAGES")}</w:p></w:hdr>`;
}
const PIE = `${CAB}<w:ftr ${NS}><w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="6" w:space="6" w:color="000000"/></w:pBdr>${JUNTO}${CENTRO}</w:pPr>${run("COMPROMETIDOS CON LA CALIDAD",true,false,16)}</w:p></w:ftr>`;
const ESTILOS = `${CAB}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Tahoma" w:hAnsi="Tahoma" w:eastAsia="Tahoma" w:cs="Tahoma"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="es-CO"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="240" w:line="276" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`;
const NUMERACION = `${CAB}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="567" w:hanging="340"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
const PKG = "http://schemas.openxmlformats.org/package/2006/", OFI = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/", CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const rels = a => `${CAB}<Relationships xmlns="${PKG}relationships">${a.map(([t,dest],i)=>`<Relationship Id="rId${i+1}" Type="${OFI}${t}" Target="${dest}"/>`).join("")}</Relationships>`;

/* ---- ZIP sin comprimir ---- */
const TABLA = Array.from({length:256},(_,n)=>{ for(let k=0;k<8;k++) n = n&1 ? 0xEDB88320^(n>>>1) : n>>>1; return n>>>0; });
const crc32 = b => { let c = 0xFFFFFFFF; for(let i=0;i<b.length;i++) c = TABLA[(c^b[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; };
function zip(archivos){
  const enc = new TextEncoder(), cuerpo = [], indice = []; let pos = 0, tamIndice = 0;
  const cab = (firma, campos) => { const b = new DataView(new ArrayBuffer(4+campos.reduce((a,[n])=>a+n,0))); b.setUint32(0,firma,true); let o = 4; for(const [n,v] of campos){ n===2 ? b.setUint16(o,v,true) : b.setUint32(o,v,true); o += n; } return new Uint8Array(b.buffer); };
  for(const [nombre, cont] of archivos){
    const n = enc.encode(nombre), b = typeof cont==="string" ? enc.encode(cont) : cont;
    const comun = [[2,20],[2,0x800],[2,0],[2,0],[2,0x5C21],[4,crc32(b)],[4,b.length],[4,b.length],[2,n.length],[2,0]];
    const c1 = cab(0x04034b50, comun), c2 = cab(0x02014b50, [[2,20],...comun,[2,0],[2,0],[2,0],[4,0],[4,pos]]);
    cuerpo.push(c1,n,b); indice.push(c2,n); pos += c1.length+n.length+b.length; tamIndice += c2.length+n.length;
  }
  return new Blob([...cuerpo,...indice,cab(0x06054b50,[[2,0],[2,0],[2,archivos.length],[2,archivos.length],[4,tamIndice],[4,pos],[2,0]])],{type:CT.replace(/\.$/,"")+".document"});
}
async function crear(tipo, d){
  const r = await fetch("logo-idsn.png"); if(!r.ok) throw new Error("No se pudo cargar el logo del encabezado");
  const logo = new Uint8Array(await r.arrayBuffer());
  const doc = documentoXML(tipo, d);
  const blob = zip([
    ["[Content_Types].xml", `${CAB}<Types xmlns="${PKG}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/>${[["styles","styles"],["numbering","numbering"],["header1","header"],["footer1","footer"]].map(([f,t])=>`<Override PartName="/word/${f}.xml" ContentType="${CT}${t}+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", rels([["officeDocument","word/document.xml"]])],
    ["word/document.xml", doc],
    ["word/_rels/document.xml.rels", rels([["header","header1.xml"],["footer","footer1.xml"],["styles","styles.xml"],["numbering","numbering.xml"]])],
    ["word/styles.xml", ESTILOS], ["word/numbering.xml", NUMERACION],
    ["word/header1.xml", encabezadoXML(TIPOS[tipo].fmt)], ["word/_rels/header1.xml.rels", rels([["image","media/logo.png"]])],
    ["word/footer1.xml", PIE], ["word/media/logo.png", logo] ]);
  const huecos = ((doc+encabezadoXML(TIPOS[tipo].fmt)).match(/<w:highlight/g)||[]).length;
  const nombre = `${TIPOS[tipo].n} ${d.radicado||""}`.normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[\\/:*?"<>|]+/g,"-").trim().toUpperCase()+".docx";
  return { blob, nombre, huecos };
}
return { TIPOS, TIPO_POR_ESTADO, SIN_IDENTIFICAR, crear };
})();

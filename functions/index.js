const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const https = require("https");

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const CLIMA_COLLECTION = "config_guardia";
const CLIMA_DOC_ID = "clima_estacion";
const COOLDOWN_MS = 60 * 1000;

const obtenerDatosEstacion = () => {
  return new Promise((resolve, reject) => {
    const req = https.get("https://www.5900.com.ar/clima/clientraw.txt", (res) => {
      if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
        res.resume();
        reject(new Error(`Respuesta HTTP inválida de la estación: ${res.statusCode}`));
        return;
      }

      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => resolve(data));
    });

    req.setTimeout(10000, () => {
      req.destroy(new Error("Timeout al consultar la estación meteorológica."));
    });

    req.on("error", (err) => reject(err));
  });
};

const actualizarClimaEnFirestore = async () => {
  const text = await obtenerDatosEstacion();
  const data = text.trim().split(" ");

  if (data[0] !== "12345") {
    throw new Error("Formato inválido de la estación 5900.");
  }

  const climaData = {
    temperatura: parseFloat(data[4]),
    tendenciaTemp: parseFloat(data[143] || 0),
    sensacion: parseFloat(data[44]),
    humedad: parseInt(data[5], 10),
    tendenciaHum: parseFloat(data[144] || 0),
    presion: parseFloat(data[6]),
    tendenciaPresion: parseFloat(data[50] || 0),
    lluvia: parseFloat(data[7]),
    viento: parseFloat(data[1]), // Directo en km/h (promedio estable de 10 min)
    rafagas: parseFloat(data[2]), // Directo en km/h (ráfaga del momento)
    direccion: parseInt(data[3], 10),
    iconoNum: parseInt(data[48], 10),
    actualizadoEn: admin.firestore.FieldValue.serverTimestamp(),
  };

  await admin
    .firestore()
    .collection(CLIMA_COLLECTION)
    .doc(CLIMA_DOC_ID)
    .set(climaData);

  return climaData;
};

exports.actualizarClimaEstacion = onSchedule("every 5 minutes", async () => {
  try {
    await actualizarClimaEnFirestore();
    logger.log("Clima actualizado en Firestore (programado cada 5 min).");
  } catch (error) {
    logger.error("Fallo al obtener datos del clima:", error);
  }
});

exports.refrescarClimaManual = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError(
      "unauthenticated",
      "Debés iniciar sesión para actualizar los datos meteorológicos."
    );
  }

  const docRef = admin.firestore().collection(CLIMA_COLLECTION).doc(CLIMA_DOC_ID);
  const snap = await docRef.get();

  if (snap.exists) {
    const actualizadoEn = snap.data()?.actualizadoEn;
    if (actualizadoEn && typeof actualizadoEn.toMillis === "function") {
      const transcurridoMs = Date.now() - actualizadoEn.toMillis();
      if (transcurridoMs < COOLDOWN_MS) {
        const segundosRestantes = Math.max(
          1,
          Math.ceil((COOLDOWN_MS - transcurridoMs) / 1000)
        );
        return {
          actualizado: false,
          enCooldown: true,
          segundosRestantes,
          mensaje: `El clima se actualizó hace menos de 1 minuto. Esperá ${segundosRestantes}s.`,
        };
      }
    }
  }

  try {
    await actualizarClimaEnFirestore();
    logger.log("Clima actualizado manualmente en Firestore.", {
      uid: request.auth.uid,
    });
    return {
      actualizado: true,
      enCooldown: false,
    };
  } catch (error) {
    logger.error("Fallo al refrescar datos del clima manualmente:", error);
    throw new HttpsError(
      "internal",
      "No se pudo consultar la estación meteorológica en este momento."
    );
  }
});

// functions/index.js — Firebase Cloud Functions
//
// SETUP:
// 1. cd functions && npm install node-fetch google-auth-library
// 2. firebase deploy --only functions

const {onDocumentCreated} = require("firebase-functions/v2/firestore");
const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {initializeApp} = require("firebase-admin/app");
const {getFirestore} = require("firebase-admin/firestore");
const {getMessaging} = require("firebase-admin/messaging");
const {GoogleAuth} = require("google-auth-library");

initializeApp();

const db = getFirestore();
const fcm = getMessaging();

const RECAPTCHA_KEY = "6Ldr6w8tAAAAACj_9EVKLituj_VW2ZTeKzrkI60P";
const GCP_PROJECT = "ironclad-fitness-8b32c";
const SCORE_THRESHOLD = 0.5;
const RECAPTCHA_API =
  "https://recaptchaenterprise.googleapis.com/v1/projects/" +
  GCP_PROJECT + "/assessments";

// -- verifyRecaptcha callable -------------------------------------------------
// Called from the client via httpsCallable(functions, 'verifyRecaptcha').
// Verifies the reCAPTCHA Enterprise token server-side.
// Returns { passed: true/false, score: 0.0-1.0 }.
// Fails open on errors so legitimate users are never blocked.
exports.verifyRecaptcha = onCall(
    {enforceAppCheck: true},
    async (request) => {
      const {token, action} = request.data;

      if (!token || typeof token !== "string") {
        throw new HttpsError("invalid-argument", "Missing reCAPTCHA token.");
      }

      try {
        const auth = new GoogleAuth({
          scopes: ["https://www.googleapis.com/auth/cloud-platform"],
        });
        const client = await auth.getClient();
        const accessToken = (await client.getAccessToken()).token;

        const response = await fetch(RECAPTCHA_API, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            event: {
              token,
              siteKey: RECAPTCHA_KEY,
              expectedAction: action,
            },
          }),
        });

        if (!response.ok) {
          const errText = await response.text();
          console.error("reCAPTCHA API error:", errText);
          return {passed: true, score: null, error: "api-error"};
        }

        const assessment = await response.json();
        const score = assessment?.riskAnalysis?.score ?? null;
        const valid = assessment?.tokenProperties?.valid ?? false;
        const actionMatch =
          assessment?.tokenProperties?.action === action;

        console.log("reCAPTCHA assessment:", {
          action,
          score,
          valid,
          actionMatch,
          reasons: assessment?.riskAnalysis?.reasons,
        });

        if (!valid || !actionMatch) {
          return {passed: false, score, reason: "invalid-token"};
        }

        const passed = score !== null && score >= SCORE_THRESHOLD;
        return {passed, score};
      } catch (err) {
        console.error("verifyRecaptcha error:", err);
        return {passed: true, score: null, error: "internal-error"};
      }
    },
);


// -- sendPushNotification -----------------------------------------------------
// Fires when admin queues a push in /notificationQueue
exports.sendPushNotification = onDocumentCreated(
    "notificationQueue/{docId}",
    async (event) => {
      const data = event.data.data();
      const {targetUid, title, body} = data;

      try {
        const userSnap = await db.collection("users").doc(targetUid).get();
        const token = userSnap.data()?.fcmToken;

        if (!token) {
          console.warn("No FCM token for user:", targetUid);
          await event.data.ref.update({status: "no-token"});
          return;
        }

        await fcm.send({
          token,
          notification: {title, body},
          webpush: {
            notification: {
              title,
              body,
              icon: "/icon-192.png",
              badge: "/icon-96.png",
              tag: "ironclad-notification",
            },
            fcmOptions: {link: "/"},
          },
        });

        await event.data.ref.update({status: "sent"});
        console.log("Push sent to:", targetUid);
      } catch (err) {
        console.error("Push send error:", err);
        await event.data.ref.update({status: "error", error: err.message});
      }
    },
);


// -- notifyOnWorkoutComplete --------------------------------------------------
exports.notifyOnWorkoutComplete = onDocumentCreated(
    "users/{uid}/workoutHistory/{entry}",
    async (event) => {
      const data = event.data.data();
      if (data.status !== "completed") return;

      const userSnap =
        await db.collection("users").doc(event.params.uid).get();
      const client = userSnap.data();
      const name = client?.name || "A client";

      const adminsSnap = await db.collection("users")
          .where("role", "==", "admin")
          .where("notifEnabled", "==", true)
          .get();

      const messages = adminsSnap.docs
          .filter((d) => d.data().fcmToken)
          .map((d) => ({
            token: d.data().fcmToken,
            notification: {
              title: "Workout Completed",
              body: `${name} just completed ${data.dayLabel || "a session"}.`,
            },
            webpush: {
              notification: {
                icon: "/icon-192.png",
                badge: "/icon-96.png",
                tag: "workout-complete",
              },
            },
          }));

      if (!messages.length) return;

      const result = await fcm.sendEach(messages);
      console.log(`Sent ${result.successCount} admin notification(s).`);
    },
);


// -- notifyOnWorkoutMissed ----------------------------------------------------
exports.notifyOnWorkoutMissed = onDocumentCreated(
    "users/{uid}/workoutHistory/{entry}",
    async (event) => {
      const data = event.data.data();
      if (data.status !== "missed") return;

      const userSnap =
        await db.collection("users").doc(event.params.uid).get();
      const client = userSnap.data();
      const name = client?.name || "A client";

      const adminsSnap = await db.collection("users")
          .where("role", "==", "admin")
          .where("notifEnabled", "==", true)
          .get();

      const messages = adminsSnap.docs
          .filter((d) => d.data().fcmToken)
          .map((d) => ({
            token: d.data().fcmToken,
            notification: {
              title: "Missed Workout Alert",
              body: `${name} missed ${data.dayLabel || "a session"}.`,
            },
            webpush: {
              notification: {
                icon: "/icon-192.png",
                badge: "/icon-96.png",
                tag: "workout-missed",
              },
            },
          }));

      if (!messages.length) return;

      const result = await fcm.sendEach(messages);
      console.log(`Sent ${result.successCount} missed-workout alert(s).`);
    },
);

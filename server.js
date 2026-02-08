const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const dotenv = require("dotenv");
const path = require("path");
const http = require("http");
const WebSocket = require("ws");
const exphbs = require("express-handlebars");
const Handlebars = require("handlebars");

dotenv.config();

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3200;

// WebSocket server
const wss = new WebSocket.Server({ server });
const clients = new Set();

wss.on("connection", (ws) => {
  clients.add(ws);
  console.log("✅ New WebSocket client connected");

  ws.on("close", () => {
    clients.delete(ws);
    console.log("❌ WebSocket client disconnected");
  });

  ws.on("error", (error) => {
    console.error("WebSocket error:", error);
  });
});

// Handlebars sozlamalari
app.engine(
  ".hbs",
  exphbs.engine({
    extname: ".hbs",
    defaultLayout: "main",
    layoutsDir: path.join(__dirname, "views/layout"),
    partialsDir: path.join(__dirname, "views/partials"),
    helpers: {
      eq: (a, b) => a === b,
      neq: (a, b) => a !== b,
      lt: (a, b) => a < b,
      gt: (a, b) => a > b,
      lte: (a, b) => a <= b,
      gte: (a, b) => a >= b,
      and: (...args) => args.slice(0, -1).every(Boolean),
      or: (...args) => args.slice(0, -1).some(Boolean),
      json: (context) => JSON.stringify(context),
      range: function (start, end) {
        let accum = "";
        for (let i = start; i <= end; i++) {
          accum += `<option value="${i}-band">${i}-band</option>`;
        }
        return new Handlebars.SafeString(accum);
      },
    },
  }),
);

app.set("view engine", ".hbs");
app.set("views", path.join(__dirname, "views"));

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

mongoose
  .connect(process.env.MONGO_URL, {
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    connectTimeoutMS: 10000,
    maxPoolSize: 10,
    retryWrites: true,
    w: "majority",
  })
  .then(() => console.log("✅ MongoDB connected"))
  .catch((err) => console.error("❌ MongoDB connection error:", err.message));

mongoose.connection.on("disconnected", () => {
  console.warn("⚠️ MongoDB disconnected");
});

mongoose.connection.on("reconnected", () => {
  console.log("🔁 MongoDB reconnected");
});

// Schemalar
const BandValueSchema = new mongoose.Schema({
  band: { type: String, required: true },
  value: { type: Number, required: true, min: 0, max: 10000 },
  percentage: { type: Number, required: true, min: 0, max: 100 },
  timestamp: { type: String, required: true },
  date: { type: Date, default: Date.now },
  hour: { type: Number, required: true }, // Soatni alohida saqlash (8-17 oralig'ida)
});

const NotificationSchema = new mongoose.Schema({
  message: { type: String, required: true },
  duration: { type: Number, default: 240 }, // soniyalarda
  sender: { type: String, default: "user" },
  timestamp: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
  isActive: { type: Boolean, default: true },
});

const BandValue = mongoose.model("BandValue", BandValueSchema);
const Notification = mongoose.model("Notification", NotificationSchema);

async function cleanupExpiredNotifications() {
  if (mongoose.connection.readyState !== 1) {
    console.warn("⚠️ MongoDB not connected, skip notification cleanup");
    return;
  }

  try {
    const result = await Notification.deleteMany({
      expiresAt: { $lt: new Date() },
    });

    if (result.deletedCount > 0) {
      console.log(
        `🧹 ${result.deletedCount} ta expired notification o'chirildi`,
      );
    }
  } catch (error) {
    console.error("Error cleaning notifications:", error.message);
  }
}

setInterval(cleanupExpiredNotifications, 5 * 60 * 1000);

// Test ma'lumotlarni qo'shish
async function seedTestData() {
  try {
    const count = await BandValue.countDocuments();
    if (count === 0) {
      console.log("📊 Test ma'lumotlar qo'shilmoqda...");
      const testData = [];
      const now = new Date();

      // Ishlash soatlari: 8:00 dan 17:00 gacha
      const workHours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

      for (let day = 0; day < 7; day++) {
        for (let hour of workHours) {
          for (let band = 1; band <= 14; band++) {
            const date = new Date(now);
            date.setDate(date.getDate() - day);
            date.setHours(hour, Math.floor(Math.random() * 60), 0, 0);

            const value = Math.floor(Math.random() * 201);
            const scaledValue = Math.round((value / 200) * 10000);
            const percentage = Math.round((value / 200) * 100);
            const timestamp = `${hour.toString().padStart(2, "0")}:${Math.floor(
              Math.random() * 60,
            )
              .toString()
              .padStart(2, "0")}`;

            testData.push({
              band: `${band}-band`,
              value: scaledValue,
              percentage: percentage,
              timestamp: timestamp,
              date: date,
              hour: hour,
            });
          }
        }
      }

      await BandValue.insertMany(testData);
      console.log(`✅ ${testData.length} ta test ma'lumot qo'shildi`);
    }
  } catch (error) {
    console.error("Test ma'lumot qo'shishda xatolik:", error);
  }
}

// --- API ROUTES ---

// 1. Band qiymatini saqlash
app.post("/api/band-values", async (req, res) => {
  try {
    const { band, value } = req.body;

    if (!band || value === undefined) {
      return res.status(400).json({
        success: false,
        error: "Band va qiymat kiritilishi kerak",
      });
    }

    const intValue = parseInt(value);
    if (isNaN(intValue) || intValue < 0 || intValue > 200) {
      return res.status(400).json({
        success: false,
        error: "Qiymat 0 dan 200 gacha bo'lishi kerak",
      });
    }

    const scaledValue = Math.round((intValue / 200) * 10000);
    const percentage = Math.round((intValue / 200) * 100);
    const now = new Date();
    const timestamp = now.toLocaleTimeString("uz-UZ", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const hour = now.getHours();

    const bandValue = new BandValue({
      band,
      value: scaledValue,
      percentage,
      timestamp,
      date: now,
      hour: hour,
    });

    await bandValue.save();

    res.status(201).json({
      success: true,
      message: `${band} uchun ${value} qiymati saqlandi`,
      data: {
        band,
        value: intValue,
        percentage,
        timestamp,
        hour: hour,
      },
    });
  } catch (err) {
    console.error("Save error:", err);
    res.status(500).json({
      success: false,
      error: "Server xatosi",
    });
  }
});

// 2. So'nggi N soatlik ma'lumotlarni olish
app.get("/api/band-values/last-hours/:hours", async (req, res) => {
  try {
    const hours = parseInt(req.params.hours) || 10;
    const cutoffDate = new Date();
    cutoffDate.setHours(cutoffDate.getHours() - hours);

    const bandValues = await BandValue.find({
      date: { $gte: cutoffDate },
    }).sort({ date: -1 });

    const formattedValues = bandValues.map((item) => ({
      band: item.band,
      value: Math.round((item.value / 10000) * 200),
      percentage: item.percentage,
      timestamp: item.timestamp,
      date: item.date,
      hour: item.hour,
    }));

    res.json({
      success: true,
      count: formattedValues.length,
      data: formattedValues,
    });
  } catch (err) {
    console.error("Last hours error:", err);
    res.status(500).json({
      success: false,
      error: "Server xatosi",
    });
  }
});

// 3. Statistik ma'lumotlar
app.get("/api/band-values/stats", async (req, res) => {
  try {
    const bandValues = await BandValue.find({}).sort({ date: -1 }).limit(100);

    if (!bandValues.length) {
      return res.json({
        success: true,
        lastValue: null,
        averagePercentage: 0,
        totalCount: 0,
        highestBand: null,
        lowestBand: null,
      });
    }

    const lastValue = bandValues[0];
    const totalPercentage = bandValues.reduce(
      (sum, val) => sum + val.percentage,
      0,
    );
    const averagePercentage = totalPercentage / bandValues.length;

    const bandGroups = {};
    bandValues.forEach((val) => {
      if (!bandGroups[val.band]) bandGroups[val.band] = [];
      bandGroups[val.band].push(val.percentage);
    });

    let highestBand = null,
      highestAvg = -1,
      lowestBand = null,
      lowestAvg = 101;

    Object.keys(bandGroups).forEach((band) => {
      const avg =
        bandGroups[band].reduce((a, b) => a + b, 0) / bandGroups[band].length;
      if (avg > highestAvg) {
        highestAvg = avg;
        highestBand = band;
      }
      if (avg < lowestAvg) {
        lowestAvg = avg;
        lowestBand = band;
      }
    });

    const lastFormattedValue = Math.round((lastValue.value / 10000) * 200);

    res.json({
      success: true,
      lastValue: {
        band: lastValue.band,
        value: lastFormattedValue,
        percentage: lastValue.percentage,
        timestamp: lastValue.timestamp,
      },
      averagePercentage: Math.round(averagePercentage * 10) / 10,
      totalCount: bandValues.length,
      highestBand: {
        band: highestBand,
        average: highestBand ? Math.round(highestAvg * 10) / 10 : 0,
      },
      lowestBand: {
        band: lowestBand,
        average: lowestBand ? Math.round(lowestAvg * 10) / 10 : 0,
      },
    });
  } catch (err) {
    console.error("Stats error:", err);
    res.status(500).json({
      success: false,
      error: "Server xatosi",
    });
  }
});

// 4. Notification yuborish (faqat chart-view uchun)
app.post("/api/notifications", async (req, res) => {
  try {
    const { message, duration = 240, sender = "user" } = req.body;

    if (!message || message.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: "Xabar matni bo'sh bo'lishi mumkin emas",
      });
    }

    const expiresAt = new Date(Date.now() + duration * 1000);

    const notification = new Notification({
      message: message.trim(),
      duration: duration,
      sender,
      expiresAt,
      isActive: true,
    });

    await notification.save();

    res.status(201).json({
      success: true,
      message:
        "Xabar muvaffaqiyatli yuborildi (faqat chart-view sahifasida ko'rinadi)",
      data: {
        id: notification._id,
        message: notification.message,
        duration: notification.duration,
        expiresAt: notification.expiresAt,
        timestamp: notification.timestamp,
      },
    });
  } catch (err) {
    console.error("Notification save error:", err);
    res.status(500).json({
      success: false,
      error: "Xabar yuborishda xatolik",
    });
  }
});

// 5. Faol notificationlarni olish (faqat chart-view uchun)
app.get("/api/notifications/active", async (req, res) => {
  try {
    const now = new Date();

    const notifications = await Notification.find({
      isActive: true,
      expiresAt: { $gt: now },
    })
      .sort({ timestamp: -1 })
      .limit(10);

    res.json({
      success: true,
      count: notifications.length,
      data: notifications.map((notif) => ({
        id: notif._id,
        message: notif.message,
        sender: notif.sender,
        duration: notif.duration,
        timestamp: notif.timestamp,
        expiresAt: notif.expiresAt,
        timeLeft: Math.max(0, notif.expiresAt - now),
      })),
    });
  } catch (err) {
    console.error("Get notifications error:", err);
    res.status(500).json({
      success: false,
      error: "Xabarlarni olishda xatolik",
    });
  }
});

// 9. Grafik uchun band ma'lumotlari (har bir band alohida)
app.get("/api/bands/chart-data", async (req, res) => {
  try {
    const { band } = req.query;
    
    if (!band) {
      return res.status(400).json({
        success: false,
        error: "Band parametri kiritilishi kerak"
      });
    }

    // Oxirgi 24 soatlik ma'lumotlarni olish
    const cutoffDate = new Date();
    cutoffDate.setHours(cutoffDate.getHours() - 24);

    const bandValues = await BandValue.find({
      band: band,
      date: { $gte: cutoffDate },
      hour: { $gte: 8, $lte: 17 } // Faqat ish soatlari
    }).sort({ date: 1 });

    // Ish soatlari
    const workHours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
    
    // Har bir soat uchun ma'lumotlarni guruhlash
    const hourlyData = {};
    
    // Boshlang'ich qiymatlar
    workHours.forEach(hour => {
      hourlyData[hour] = {
        value: 0,
        percentage: 0,
        count: 0
      };
    });

    // Ma'lumotlarni guruhlash
    bandValues.forEach(item => {
      const hour = item.hour;
      if (hourlyData[hour]) {
        // O'rtacha qiymatni hisoblash uchun yig'indi
        hourlyData[hour].value += Math.round((item.value / 10000) * 200);
        hourlyData[hour].percentage += item.percentage;
        hourlyData[hour].count += 1;
      }
    });

    // O'rtacha qiymatlarni hisoblash
    workHours.forEach(hour => {
      if (hourlyData[hour].count > 0) {
        hourlyData[hour].value = Math.round(hourlyData[hour].value / hourlyData[hour].count);
        hourlyData[hour].percentage = Math.round(hourlyData[hour].percentage / hourlyData[hour].count);
      }
    });

    // Agar ma'lumot bo'lmasa, demo ma'lumot
    const hasData = bandValues.length > 0;
    if (!hasData) {
      workHours.forEach(hour => {
        hourlyData[hour] = {
          value: Math.floor(Math.random() * 201),
          percentage: Math.floor(Math.random() * 101),
          count: Math.floor(Math.random() * 5) + 1
        };
      });
    }

    res.json({
      success: true,
      band: band,
      hasData: hasData,
      totalRecords: bandValues.length,
      data: hourlyData
    });

  } catch (err) {
    console.error("Chart data error:", err);
    res.status(500).json({
      success: false,
      error: "Grafik ma'lumotlarini yuklashda xatolik"
    });
  }
});
// 10. Bugungi band ma'lumotlari
app.get("/api/bands/today/:band", async (req, res) => {
  try {
    const band = req.params.band;
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const bandValues = await BandValue.find({
      band: band,
      date: { $gte: today, $lt: tomorrow },
      hour: { $gte: 8, $lte: 17 }
    }).sort({ date: 1 });

    const formattedValues = bandValues.map(item => ({
      hour: item.hour,
      value: Math.round((item.value / 10000) * 200),
      percentage: item.percentage,
      timestamp: item.timestamp,
      date: item.date
    }));

    res.json({
      success: true,
      band: band,
      count: formattedValues.length,
      data: formattedValues
    });

  } catch (err) {
    console.error("Today band data error:", err);
    res.status(500).json({
      success: false,
      error: "Bugungi ma'lumotlarni yuklashda xatolik"
    });
  }
});

// 6. Grafiklar uchun band ma'lumotlari (chart-view uchun)
app.get("/api/bands/summary", async (req, res) => {
  try {
    const hours = parseInt(req.query.hours) || 10;
    const cutoffDate = new Date();
    cutoffDate.setHours(cutoffDate.getHours() - hours);

    // Faqat ish soatlari (8-17) uchun ma'lumot
    const bandValues = await BandValue.find({
      date: { $gte: cutoffDate },
      hour: { $gte: 8, $lte: 17 },
    }).sort({ date: 1 });

    const bands = Array.from({ length: 14 }, (_, i) => `${i + 1}-band`);
    const workHours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

    // Har bir soat uchun har bir bandning o'rtacha qiymati
    const summary = {};

    workHours.forEach((hour) => {
      summary[hour] = {};
      bands.forEach((band) => {
        const hourData = bandValues.filter(
          (item) => item.hour === hour && item.band === band,
        );

        if (hourData.length > 0) {
          const totalValue = hourData.reduce(
            (sum, item) => sum + Math.round((item.value / 10000) * 200),
            0,
          );
          const avgValue = Math.round(totalValue / hourData.length);
          const totalPercentage = hourData.reduce(
            (sum, item) => sum + item.percentage,
            0,
          );
          const avgPercentage = Math.round(totalPercentage / hourData.length);

          summary[hour][band] = {
            value: avgValue,
            percentage: avgPercentage,
            count: hourData.length,
          };
        } else {
          summary[hour][band] = {
            value: 0,
            percentage: 0,
            count: 0,
          };
        }
      });
    });

    res.json({
      success: true,
      hours: workHours.map((h) => `${h.toString().padStart(2, "0")}:00`),
      bands: bands,
      data: summary,
      totalRecords: bandValues.length,
    });
  } catch (err) {
    console.error("Summary error:", err);
    res.status(500).json({
      success: false,
      error: "Server xatosi",
      data: getDemoSummary(),
    });
  }
});

function getDemoSummary() {
  const bands = Array.from({ length: 14 }, (_, i) => `${i + 1}-band`);
  const workHours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  const summary = {};

  workHours.forEach((hour) => {
    summary[hour] = {};
    bands.forEach((band) => {
      summary[hour][band] = {
        value: Math.floor(Math.random() * 201),
        percentage: Math.floor(Math.random() * 101),
        count: Math.floor(Math.random() * 10) + 1,
      };
    });
  });

  return {
    hours: workHours.map((h) => `${h.toString().padStart(2, "0")}:00`),
    bands: bands,
    data: summary,
    totalRecords: 140,
  };
}

// 7. Filter ma'lumotlari
app.get("/api/band-values/filter", async (req, res) => {
  try {
    const { startDate, endDate, band, minValue, maxValue } = req.query;

    const filter = {};

    // Sana filteri
    if (startDate || endDate) {
      filter.date = {};
      if (startDate) {
        const start = new Date(startDate);
        start.setHours(0, 0, 0, 0);
        filter.date.$gte = start;
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        filter.date.$lte = end;
      }
    }

    // Band filteri
    if (band) {
      filter.band = band;
    }

    // Qiymat filteri
    if (minValue || maxValue) {
      filter.percentage = {};
      if (minValue) {
        filter.percentage.$gte = parseInt(minValue);
      }
      if (maxValue) {
        filter.percentage.$lte = parseInt(maxValue);
      }
    }

    const bandValues = await BandValue.find(filter)
      .sort({ date: -1 })
      .limit(500);

    const formattedValues = bandValues.map((item) => ({
      id: item._id,
      band: item.band,
      value: Math.round((item.value / 10000) * 200),
      percentage: item.percentage,
      timestamp: item.timestamp,
      date: item.date,
      hour: item.hour,
    }));

    res.json({
      success: true,
      count: formattedValues.length,
      data: formattedValues,
    });
  } catch (err) {
    console.error("Filter error:", err);
    res.status(500).json({
      success: false,
      error: "Filtrlashda xatolik yuz berdi",
    });
  }
});

// 8. Bugungi ma'lumotlarni olish (chart-view real-time uchun)
app.get("/api/band-values/today", async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const bandValues = await BandValue.find({
      date: { $gte: today, $lt: tomorrow },
      hour: { $gte: 8, $lte: 17 },
    }).sort({ date: 1 });

    const formattedValues = bandValues.map((item) => ({
      band: item.band,
      value: Math.round((item.value / 10000) * 200),
      percentage: item.percentage,
      timestamp: item.timestamp,
      hour: item.hour,
      date: item.date,
    }));

    res.json({
      success: true,
      count: formattedValues.length,
      data: formattedValues,
    });
  } catch (err) {
    console.error("Today data error:", err);
    res.status(500).json({
      success: false,
      error: "Server xatosi",
    });
  }
});

// 11. Bandlar bo'yicha summary table uchun ma'lumot
app.get("/api/bands/summary-table", async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const bands = Array.from({length: 14}, (_, i) => `${i+1}-band`);
    const bandStats = [];

    for (const band of bands) {
      // Bugungi ma'lumotlarni olish
      const todayData = await BandValue.find({
        band: band,
        date: { $gte: today, $lt: tomorrow },
        hour: { $gte: 8, $lte: 17 }
      });

      // Oxirgi ma'lumotni olish
      const lastData = await BandValue.findOne({ band: band })
        .sort({ date: -1 })
        .limit(1);

      // O'rtacha qiymatlarni hisoblash
      let todayCount = todayData.length;
      let totalValue = 0;
      let totalPercentage = 0;

      todayData.forEach(item => {
        totalValue += Math.round((item.value / 10000) * 200);
        totalPercentage += item.percentage;
      });

      const avgValue = todayCount > 0 ? Math.round(totalValue / todayCount) : 0;
      const avgPercentage = todayCount > 0 ? Math.round(totalPercentage / todayCount) : 0;

      bandStats.push({
        band: band,
        lastValue: lastData ? Math.round((lastData.value / 10000) * 200) : 0,
        percentage: lastData ? lastData.percentage : 0,
        todayCount: todayCount,
        avgValue: avgValue,
        avgPercentage: avgPercentage
      });
    }

    res.json({
      success: true,
      data: bandStats
    });

  } catch (err) {
    console.error("Summary table error:", err);
    res.status(500).json({
      success: false,
      error: "Statistik ma'lumotlarni yuklashda xatolik"
    });
  }
});

// --- VIEW ROUTES ---

app.get("/", (req, res) =>
  res.render("user", {
    title: "Tikuv Nazorati - Xabar Jo'natish",
    page: "user",
    pageDescription: "Tizimga xabar qoldirish",
  }),
);

app.get("/band-selector", (req, res) =>
  res.render("band-selector", {
    title: "Band Tahrirlash - Tikuv Nazorati",
    page: "band-selector",
    pageDescription: "Soatlik band qiymatlarini kiritish",
  }),
);

app.get("/chart-view", (req, res) =>
  res.render("chart-view", {
    title: "Grafik Ko'rish - Tikuv Nazorati",
    page: "chart-view",
    pageDescription: "Real-time grafik ko'rish",
  }),
);

app.get("/filter", (req, res) =>
  res.render("filter", {
    title: "Filtrlash - Tikuv Nazorati",
    page: "filter",
    pageDescription: "Ma'lumotlarni filtrlash va ko'rish",
  }),
);

app.get("*", (req, res) =>
  res.status(404).render("404", {
    title: "404 - Sahifa topilmadi",
    page: "404",
    pageDescription: "Sahifa topilmadi",
  }),
);

// Band qiymati saqlanganda WebSocket orqali barcha clientlarga yangilik yuborish
async function broadcastBandUpdate(bandValue) {
    const message = {
        type: 'bandUpdate',
        data: {
            band: bandValue.band,
            value: Math.round((bandValue.value / 10000) * 200),
            percentage: bandValue.percentage,
            timestamp: bandValue.timestamp,
            hour: bandValue.hour
        }
    };

    clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify(message));
        }
    });
}

// Band qiymatini saqlash API ni yangilash
app.post("/api/band-values", async (req, res) => {
  try {
    const { band, value } = req.body;

    if (!band || value === undefined) {
      return res.status(400).json({
        success: false,
        error: "Band va qiymat kiritilishi kerak",
      });
    }

    const intValue = parseInt(value);
    if (isNaN(intValue) || intValue < 0 || intValue > 200) {
      return res.status(400).json({
        success: false,
        error: "Qiymat 0 dan 200 gacha bo'lishi kerak",
      });
    }

    const scaledValue = Math.round((intValue / 200) * 10000);
    const percentage = Math.round((intValue / 200) * 100);
    const now = new Date();
    const timestamp = now.toLocaleTimeString("uz-UZ", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const hour = now.getHours();

    const bandValue = new BandValue({
      band,
      value: scaledValue,
      percentage,
      timestamp,
      date: now,
      hour: hour,
    });

    await bandValue.save();

    // WebSocket orqali barcha clientlarga yangilik yuborish
    broadcastBandUpdate(bandValue);

    res.status(201).json({
      success: true,
      message: `${band} uchun ${value} qiymati saqlandi`,
      data: {
        band,
        value: intValue,
        percentage,
        timestamp,
        hour: hour,
      },
    });
  } catch (err) {
    console.error("Save error:", err);
    res.status(500).json({
      success: false,
      error: "Server xatosi",
    });
  }
});

// Server ishga tushishi
async function startServer() {
  try {
    await seedTestData();

    server.listen(PORT, () => {
      console.log(`✅ Server running on http://localhost:${PORT}`);
      console.log(`📊 Chart view: http://localhost:${PORT}/chart-view`);
      console.log(`📱 Band selector: http://localhost:${PORT}/band-selector`);
      console.log(`📨 User messages: http://localhost:${PORT}/`);
      console.log(`🔍 Filter: http://localhost:${PORT}/filter`);
      console.log(`🌐 WebSocket running on ws://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Server start error:", error);
  }
}

startServer();

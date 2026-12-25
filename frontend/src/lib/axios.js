
import axios from "axios";

export const BACKEND_URL =
  import.meta.env.VITE_BACKEND_URL ||
  (import.meta.env.MODE === "development"
    ? "http://localhost:5001"
    : "https://bubbletalk-chat-app.onrender.com");

export const axiosInstance = axios.create({
  baseURL: `${BACKEND_URL.replace(/\/+$/, "")}/api`,
  withCredentials: true,
});

axiosInstance.interceptors.request.use((config) => {
  const token = localStorage.getItem("chat-token");

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

import { create } from "zustand";
import { axiosInstance } from "../lib/axios";

let activeRequestId = 0;

export const useCallHistoryStore = create((set, get) => ({
  calls: [],
  nextCursor: null,
  isLoading: false,
  historyError: null,
  scopeUser: null,

  fetchCallHistory: async ({ withUser, append = false } = {}) => {
    const cursor = append ? get().nextCursor : null;
    if (append && (!cursor || get().isLoading)) return;

    const requestId = append ? activeRequestId : ++activeRequestId;
    const selectedUser = append ? get().scopeUser : (withUser || null);
    set({
      isLoading: true,
      historyError: null,
      ...(append ? {} : { calls: [], nextCursor: null, scopeUser: selectedUser }),
    });

    try {
      const { data } = await axiosInstance.get("/calls", {
        params: {
          ...(selectedUser ? { withUser: selectedUser } : {}),
          ...(cursor ? { before: cursor } : {}),
        },
      });
      if (requestId !== activeRequestId) return;
      set((state) => ({
        calls: append
          ? [...state.calls, ...data.calls]
          : data.calls,
        nextCursor: data.nextCursor,
      }));
    } catch (error) {
      if (requestId === activeRequestId) {
        set({ historyError: error.response?.data?.message || "Unable to load call history" });
      }
    } finally {
      if (requestId === activeRequestId) set({ isLoading: false });
    }
  },

  deleteCall: async (id) => {
    try {
      await axiosInstance.delete(`/calls/${id}`);
      set((state) => ({ calls: state.calls.filter((call) => call._id !== id) }));
      return true;
    } catch (error) {
      set({ historyError: error.response?.data?.message || "Unable to delete call history entry" });
      return false;
    }
  },

  clearCallHistory: async () => {
    activeRequestId += 1;
    set({ isLoading: false });
    try {
      await axiosInstance.delete("/calls");
      set({ calls: [], nextCursor: null, historyError: null });
      return true;
    } catch (error) {
      set({ historyError: error.response?.data?.message || "Unable to clear call history" });
      return false;
    }
  },
}));

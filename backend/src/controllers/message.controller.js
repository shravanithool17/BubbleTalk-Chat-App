import User from "../models/user.model.js";
import Message from "../models/message.model.js";
import cloudinary from "../lib/cloudinary.js";
import { getReceiverSocketId, getAllReceiverSocketIds, io } from "../lib/socket.js";

// The only profile fields other users may see.
const PUBLIC_PROFILE = "fullName profilePic";

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const getUsersForSidebar = async (req, res) => {
    try {
        const loggedUserId = req.user._id;

        const chats = await Message.aggregate([
            { $match: { $or: [{ senderId: loggedUserId }, { receiverId: loggedUserId }], receiverId: { $ne: null } } },
            {
                $group: {
                    _id: { $cond: [{ $eq: ["$senderId", loggedUserId] }, "$receiverId", "$senderId"] },
                    lastMessageAt: { $max: "$createdAt" }
                }
            },
            { $sort: { lastMessageAt: -1 } }
        ]);
        const chatUserIds = chats.map(chat => chat._id.toString());

        const users = await User.find({ _id: { $in: chatUserIds } }).select(PUBLIC_PROFILE);

        const userMap = new Map(users.map(u => [u._id.toString(), u]));
        const orderedUsers = chatUserIds.map(id => userMap.get(id)).filter(Boolean);

        res.status(200).json(orderedUsers);
    } catch (error) {
        console.error("Error fetching users for sidebar:", error);
        res.status(500).json({ error: "Internal server error" });
    }
};

export const searchUsers = async (req, res) => {
    try {
        const loggedUserId = req.user._id;
        const { query } = req.query;

        if (typeof query !== "string" || !query.trim()) {
            return res.status(200).json([]);
        }

        // Every typed word must be in the name, in any order. Emails only match in full, so they cannot be guessed.
        const text = query.trim().slice(0, 100);
        const users = await User.find({
            _id: { $ne: loggedUserId },
            $or: [
                { $and: text.split(/\s+/).map(word => ({ fullName: new RegExp(escapeRegex(word), "i") })) },
                { email: new RegExp(`^${escapeRegex(text)}$`, "i") }
            ]
        }).select(PUBLIC_PROFILE).sort({ fullName: 1 }).limit(20);

        res.status(200).json(users);
    } catch (error) {
        console.error("Error in searchUsers controller:", error);
        res.status(500).json({ error: "Internal server error" });
    }
};

export const getMessagesByUserId = async (req, res) => {
    try {
        const loggedUserId = req.user._id;
        const messages = await Message.find({
            $or: [
                { senderId: loggedUserId, receiverId: req.params.id },
                { senderId: req.params.id, receiverId: loggedUserId }
            ]
        })
        .populate({
            path: "replyTo",
            select: "text image audio senderId createdAt",
            populate: { path: "senderId", select: "fullName profilePic" }
        })
        .sort({ createdAt: 1 });
        res.status(200).json(messages);
    } catch (error) {
        console.log("Error in getMessagesByUserId controller, error.message:", error.message);
        return res.status(500).json({ message: "Internal server error" });
    }
};

export const sendMessage = async (req, res) => {
    try {
        const { text, image, audio, replyTo, replyDetails } = req.body;
        const loggedUserId = req.user._id;
        const receiverId = req.params.id;

        let imageUrl = "";
        if (image) {
            const uploadedImage = await cloudinary.uploader.upload(image);
            imageUrl = uploadedImage.secure_url;
        }

        let audioUrl = "";
        if (audio) {
            if (audio.startsWith("data:audio")) {
                const uploadedAudio = await cloudinary.uploader.upload(audio, { resource_type: "video" });
                audioUrl = uploadedAudio.secure_url;
            } else {
                audioUrl = audio;
            }
        }

        const newMessage = new Message({
            senderId: loggedUserId,
            receiverId: receiverId,
            text: text || "",
            image: imageUrl,
            audio: audioUrl,
            replyTo: replyTo || null,
            replyDetails: replyDetails || null,
        });

        await newMessage.save();

        const populatedMessage = await Message.findById(newMessage._id).populate({
            path: "replyTo",
            select: "text image audio senderId createdAt",
            populate: { path: "senderId", select: "fullName profilePic" }
        });

        const receiverSockets = getAllReceiverSocketIds(receiverId);
        receiverSockets.forEach((sockId) => {
            io.to(sockId).emit("newMessage", populatedMessage);
        });
        res.status(201).json(populatedMessage);
    } catch (error) {
        console.log("Error in sendMessage controller, error.message:", error.message);
        return res.status(500).json({ message: "Internal server error" });
    }
};

export const reactToMessage = async (req, res) => {
    try {
        const { id: messageId } = req.params;
        const { emoji } = req.body;
        const userId = req.user._id;

        const message = await Message.findById(messageId);
        if (!message) return res.status(404).json({ message: "Message not found" });

        message.reactions = message.reactions.filter(r => r.userId.toString() !== userId.toString());

        if (emoji) {
            message.reactions.push({ userId, emoji });
        }

        await message.save();

        const receiverId = message.senderId.toString() === userId.toString() ? message.receiverId : message.senderId;
        if (receiverId) {
            getAllReceiverSocketIds(receiverId).forEach((sockId) => {
                io.to(sockId).emit("messageReaction", message);
            });
        }

        res.status(200).json(message);
    } catch (error) {
        console.error("Error reacting to message:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};

export const deleteMessage = async (req, res) => {
    try {
        const { id: messageId } = req.params;
        const userId = req.user._id;

        const message = await Message.findById(messageId);
        if (!message) return res.status(404).json({ message: "Message not found" });

        if (message.senderId.toString() !== userId.toString()) {
            return res.status(403).json({ message: "Unauthorized to delete message" });
        }

        await Message.findByIdAndDelete(messageId);

        if (message.receiverId) {
            getAllReceiverSocketIds(message.receiverId).forEach((sockId) => {
                io.to(sockId).emit("messageDeleted", messageId);
            });
        }

        res.status(200).json({ messageId, message: "Message deleted" });
    } catch (error) {
        console.error("Error deleting message:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};

export const editMessage = async (req, res) => {
    try {
        const { id: messageId } = req.params;
        const { text } = req.body;
        const userId = req.user._id;

        const message = await Message.findById(messageId);
        if (!message) return res.status(404).json({ message: "Message not found" });

        if (message.senderId.toString() !== userId.toString()) {
            return res.status(403).json({ message: "Unauthorized to edit message" });
        }

        message.text = text;
        message.isEdited = true;
        await message.save();

        if (message.receiverId) {
            getAllReceiverSocketIds(message.receiverId).forEach((sockId) => {
                io.to(sockId).emit("messageEdited", message);
            });
        }

        res.status(200).json(message);
    } catch (error) {
        console.error("Error editing message:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};
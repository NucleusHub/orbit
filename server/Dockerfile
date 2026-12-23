FROM node:24-alpine
WORKDIR /app
# libheif-tools: heif-convert for HEIC, which sharp's prebuilt binaries can't decode.
RUN apk add --no-cache ffmpeg libheif-tools
COPY package*.json ./
RUN npm install
COPY . .
EXPOSE 3003
CMD ["sh", "-c", "npm install && node --watch index.js"]

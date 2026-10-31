FROM node:22-alpine

# Set the working directory inside the container
WORKDIR /app

# Copy the dependency tracker and install
COPY package*.json ./
RUN npm install

# Copy the rest of your React code
COPY . .

# Start Vite. 
# --host 0.0.0.0 exposes it outside the container.
# --port 3000 matches the port we set in our docker-compose.yml.
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "3000"]

#!/bin/bash

cmd.exe /c start "" "C:\Program Files\Docker\Docker\Docker Desktop.exe";cd ~/PhotoMultipost/postiz-docker-compose; 


while ! docker info > /dev/null 2>&1; do 
    sleep 1
done

docker compose down; docker compose up -d
package azcosmosapi

import (
	"context"
	"encoding/json"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
)

func CreateItem(databaseid string, containerid string, item map[string]interface{}) error {
	_, err := CreateDocument(context.Background(), databaseid, containerid, item)
	return err
}

func CreateDocument(ctx context.Context, databaseID, containerID string, item interface{}) (azcore.ETag, error) {
	container, err := cosmosContainer(databaseID, containerID)
	if err != nil {
		return "", err
	}

	marshalled, err := json.Marshal(item)
	if err != nil {
		return "", err
	}

	response, err := container.CreateItem(ctx, partitionKey(), marshalled, nil)
	return response.ETag, err
}

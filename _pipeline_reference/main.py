from dotenv import load_dotenv

import workflow.mainflow as mainflow


if __name__ == "__main__":
    load_dotenv()
    mainflow.execute()
